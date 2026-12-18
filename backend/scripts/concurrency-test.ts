/**
 * Concurrency proof: fires many simultaneous POST /bookings at a RUNNING API and checks that the
 * hall is never oversold and a limited promo code is never over-redeemed.
 *
 * This is a DEV / STAGING HARNESS, not a client. It writes test users and PUBLISHED events straight
 * into the database DATABASE_URL points at and mints access tokens with JWT_ACCESS_SECRET. It
 * therefore refuses to run (exit 2) when NODE_ENV is production or when the host of DATABASE_URL or
 * PROOF_API_URL is not local (localhost, 127.0.0.1, ::1, or the compose names postgres, api,
 * host.docker.internal). `--force` overrides that refusal; use it only on a disposable staging stack.
 *
 *   pnpm proof                                  # 200 requests, 100 seats, promo limited to 10 uses
 *   pnpm proof -- --requests 300 --seats 50 --promo-uses 5 --keep
 *
 * Env: PROOF_API_URL (default http://localhost:3000/api/v1), DATABASE_URL and JWT_ACCESS_SECRET
 * (read from backend/.env when present; they must match the API under test).
 *
 * Setup goes straight to the database: one organizer, N customers, a fresh PUBLISHED event per
 * test. Access tokens are minted directly with JWT_ACCESS_SECRET (HS256, claims { sub, role }, the
 * same shape TokensService.issue signs in src/auth/tokens.service.ts). That keeps the per-IP auth
 * throttle (10/min, fail-closed) out of the measurement: logging in 200 customers from one IP would
 * be rate limited long before the burst. The booking path itself is untouched: every booking is a
 * real HTTP request through the JWT, role and per-user throttle guards of the running API. Final
 * state is read from the DB and from GET /events/:id. Proof data is deleted afterwards unless
 * --keep is passed.
 *
 * Exit code 0 only when every invariant holds.
 */
import '../src/config/dotenv.js';
import { JwtService } from '@nestjs/jwt';
import { PrismaPg } from '@prisma/adapter-pg';
import http from 'node:http';
import https from 'node:https';
import { parseArgs } from 'node:util';
import {
  BookingStatus,
  DiscountType,
  EventStatus,
  PrismaClient,
  Role,
} from '../src/generated/prisma/client.js';

interface Options {
  apiUrl: string;
  requests: number;
  seats: number;
  promoUses: number;
  keep: boolean;
  force: boolean;
}

/** Hosts the harness may write to without --force: loopback and the docker compose service names. */
const LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  'postgres',
  'api',
  'host.docker.internal',
]);
const MAX_REQUESTS = 5000;
const SOLD_OUT = 'Not enough tickets available';
const PROMO_EXHAUSTED = 'Promo code usage limit reached';

interface HttpResult {
  status: number;
  body: { message?: string | string[] } | undefined;
}

interface Burst {
  results: HttpResult[];
  wallMs: number;
  maxInFlight: number;
}

interface Tally {
  created: number;
  conflict: number;
  busy: number;
  other: number;
  conflictMessages: Map<string, number>;
  otherStatuses: Map<string, number>;
}

interface Check {
  name: string;
  ok: boolean;
}

function positiveInt(name: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}

function readOptions(): Options {
  const { values } = parseArgs({
    options: {
      requests: { type: 'string', default: '200' },
      seats: { type: 'string', default: '100' },
      'promo-uses': { type: 'string', default: '10' },
      keep: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
    },
    // `pnpm proof -- --requests 100` forwards a literal `--`; ignore it.
    args: process.argv.slice(2).filter((a) => a !== '--'),
  });
  const opts: Options = {
    apiUrl: (process.env.PROOF_API_URL ?? 'http://localhost:3000/api/v1').replace(/\/+$/, ''),
    requests: positiveInt('requests', values.requests),
    seats: positiveInt('seats', values.seats),
    promoUses: positiveInt('promo-uses', values['promo-uses']),
    keep: values.keep,
    force: values.force,
  };
  if (opts.requests > MAX_REQUESTS) {
    throw new Error(`--requests must be at most ${MAX_REQUESTS} (got ${opts.requests})`);
  }
  if (opts.requests <= opts.seats || opts.requests <= opts.promoUses) {
    throw new Error('--requests must exceed --seats and --promo-uses, or nothing can be rejected');
  }
  return opts;
}

function hostOf(raw: string): string | undefined {
  try {
    return new URL(raw).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return undefined;
  }
}

/** Reasons not to touch this target; empty when it is a local dev stack. */
function refusalReasons(apiUrl: string, databaseUrl: string): string[] {
  const reasons: string[] = [];
  if (process.env.NODE_ENV === 'production') reasons.push('NODE_ENV is production');
  for (const [name, raw] of [
    ['DATABASE_URL', databaseUrl],
    ['PROOF_API_URL', apiUrl],
  ] as const) {
    const host = hostOf(raw);
    if (host === undefined) reasons.push(`${name} is not a valid URL`);
    else if (!LOCAL_HOSTS.has(host)) reasons.push(`${name} host "${host}" is not local`);
  }
  return reasons;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set (export it or put it in backend/.env)`);
  return value;
}

/** One keep-alive agent with a socket per request, so every request is on the wire at once. */
function makeAgent(url: URL, sockets: number): http.Agent {
  const AgentClass = url.protocol === 'https:' ? https.Agent : http.Agent;
  return new AgentClass({ keepAlive: true, maxSockets: sockets, maxFreeSockets: sockets });
}

function send(
  agent: http.Agent,
  method: 'GET' | 'POST',
  url: URL,
  token: string | undefined,
  payload: unknown,
  onSent: () => void,
): Promise<HttpResult> {
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(
      url,
      {
        method,
        agent,
        timeout: 60_000,
        headers: {
          accept: 'application/json',
          ...(body && {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          }),
          ...(token && { authorization: `Bearer ${token}` }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: HttpResult['body'];
          try {
            parsed = text ? (JSON.parse(text) as HttpResult['body']) : undefined;
          } catch {
            parsed = { message: text.slice(0, 200) };
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
        res.on('error', reject);
      },
    );
    req.on('finish', onSent); // request fully written to the socket
    req.on('timeout', () => req.destroy(new Error(`timeout: ${method} ${url.pathname}`)));
    req.on('error', reject);
    req.end(body);
  });
}

/** Fires one booking per token at the same time; counts how many were on the wire together. */
async function burst(
  agent: http.Agent,
  apiUrl: string,
  tokens: string[],
  payload: Record<string, unknown>,
): Promise<Burst> {
  const url = new URL(`${apiUrl}/bookings`);
  let inFlight = 0;
  let maxInFlight = 0;
  const started = performance.now();
  const results = await Promise.all(
    tokens.map((token) => {
      let sent = false;
      return send(agent, 'POST', url, token, payload, () => {
        sent = true;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
      })
        .catch((err: Error): HttpResult => ({ status: 0, body: { message: err.message } }))
        .finally(() => {
          if (sent) inFlight -= 1; // only requests that were counted as on the wire
        });
    }),
  );
  return { results, wallMs: Math.round(performance.now() - started), maxInFlight };
}

function messageOf(r: HttpResult): string {
  const m = r.body?.message;
  return Array.isArray(m) ? m.join('; ') : (m ?? '');
}

function tally(results: HttpResult[]): Tally {
  const t: Tally = {
    created: 0,
    conflict: 0,
    busy: 0,
    other: 0,
    conflictMessages: new Map(),
    otherStatuses: new Map(),
  };
  for (const r of results) {
    if (r.status === 201) t.created += 1;
    else if (r.status === 409) {
      t.conflict += 1;
      const m = messageOf(r);
      t.conflictMessages.set(m, (t.conflictMessages.get(m) ?? 0) + 1);
    } else if (r.status === 503) t.busy += 1;
    else {
      t.other += 1;
      const key = `${r.status || 'network error'} ${messageOf(r)}`.trim();
      t.otherStatuses.set(key, (t.otherStatuses.get(key) ?? 0) + 1);
    }
  }
  return t;
}

const row = (label: string, value: string | number, note = ''): string =>
  `  ${label.padEnd(26)}${String(value).padStart(8)}${note ? `   ${note}` : ''}`;

function printCounts(t: Tally, b: Burst, requests: number): void {
  console.log(row('requests sent', requests));
  console.log(row('max in flight', b.maxInFlight, 'requests on the wire at the same moment'));
  console.log(row('wall time', `${b.wallMs} ms`));
  console.log(row('201 Created', t.created));
  console.log(row('409 Conflict', t.conflict));
  for (const [m, n] of t.conflictMessages) console.log(row('', n, `409 "${m}"`));
  console.log(row('503 busy (retryable)', t.busy));
  console.log(row('other statuses', t.other));
  for (const [m, n] of t.otherStatuses) console.log(row('', n, m));
}

function printChecks(checks: Check[]): void {
  for (const c of checks) console.log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}`);
}

async function main(): Promise<void> {
  const opts = readOptions();
  const databaseUrl = requireEnv('DATABASE_URL');
  const reasons = refusalReasons(opts.apiUrl, databaseUrl);
  if (reasons.length > 0 && !opts.force) {
    console.error(`Refusing to run the concurrency proof: ${reasons.join('; ')}.`);
    console.error(
      `It writes test users and PUBLISHED events into the database. Allowed hosts: ${[...LOCAL_HOSTS].join(', ')}. Pass --force only for a disposable staging stack.`,
    );
    process.exitCode = 2;
    return;
  }
  if (reasons.length > 0) console.warn(`--force: running despite: ${reasons.join('; ')}`);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  const jwt = new JwtService({
    secret: requireEnv('JWT_ACCESS_SECRET'),
    signOptions: { algorithm: 'HS256', expiresIn: 900 },
  });
  const agent = makeAgent(new URL(opts.apiUrl), opts.requests);
  const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const userIds: string[] = [];
  const eventIds: string[] = [];

  try {
    const live = await send(
      agent,
      'GET',
      new URL(`${opts.apiUrl}/health/live`),
      undefined,
      undefined,
      () => {},
    ).catch((err: Error) => {
      throw new Error(`API not reachable at ${opts.apiUrl} (${err.message}). Start it first.`);
    });
    if (live.status !== 200) throw new Error(`API health check returned ${live.status}`);

    // ---------- setup (direct DB; not under test) ----------
    const organizer = await prisma.user.create({
      data: {
        email: `proof-org-${runId}@example.com`,
        name: 'Concurrency Proof Organizer',
        role: Role.ORGANIZER,
        passwordHash: 'not-a-real-hash',
      },
    });
    userIds.push(organizer.id);
    const customers = await prisma.user.createManyAndReturn({
      data: Array.from({ length: opts.requests }, (_, i) => ({
        email: `proof-${runId}-${i}@example.com`,
        name: `Proof Customer ${i}`,
        role: Role.CUSTOMER,
        passwordHash: 'not-a-real-hash', // cannot log in; only the minted token works
      })),
      select: { id: true },
    });
    userIds.push(...customers.map((c) => c.id));
    const tokens = await Promise.all(
      customers.map((c) => jwt.signAsync({ sub: c.id, role: Role.CUSTOMER })),
    );

    const startsAt = new Date(Date.now() + 30 * 86_400_000);
    const hall = await prisma.event.create({
      data: {
        organizerId: organizer.id,
        title: `Concurrency proof ${runId}: seats`,
        description: 'Created by scripts/concurrency-test.ts',
        venue: 'Proof Hall',
        venueCapacity: opts.seats,
        startsAt,
        status: EventStatus.PUBLISHED,
        tiers: { create: { name: 'Regular', priceCents: 150_000, capacity: opts.seats } },
      },
      include: { tiers: true },
    });
    eventIds.push(hall.id);
    const promoEvent = await prisma.event.create({
      data: {
        organizerId: organizer.id,
        title: `Concurrency proof ${runId}: promo`,
        description: 'Created by scripts/concurrency-test.ts',
        venue: 'Proof Arena',
        venueCapacity: opts.requests,
        startsAt,
        status: EventStatus.PUBLISHED,
        // Room for everyone, so only the promo limit can reject a request.
        tiers: { create: { name: 'Regular', priceCents: 150_000, capacity: opts.requests } },
      },
      include: { tiers: true },
    });
    eventIds.push(promoEvent.id);
    const promoCode = `PROOF${runId.toUpperCase()}`.slice(0, 32);
    const promo = await prisma.promoCode.create({
      data: {
        eventId: promoEvent.id,
        code: promoCode,
        discountType: DiscountType.PERCENT,
        discountValue: 20,
        maxUses: opts.promoUses,
      },
    });
    const hallTier = hall.tiers[0]!;
    const promoTier = promoEvent.tiers[0]!;

    console.log(`Concurrency proof against ${opts.apiUrl}`);
    console.log(
      `${opts.requests} distinct customers each send ONE POST /bookings (quantity 1), all at once.`,
    );

    // ---------- seats test ----------
    const seatBurst = await burst(agent, opts.apiUrl, tokens, { tierId: hallTier.id, quantity: 1 });
    const seats = tally(seatBurst.results);
    const tierNow = await prisma.ticketTier.findUniqueOrThrow({ where: { id: hallTier.id } });
    const heldRows = await prisma.booking.aggregate({
      where: {
        tierId: hallTier.id,
        status: { in: [BookingStatus.PENDING, BookingStatus.PAID] },
      },
      _sum: { quantity: true },
      _count: true,
    });
    const heldByCounters = tierNow.sold + tierNow.reserved;
    const heldByRows = heldRows._sum.quantity ?? 0;
    const oversold = Math.max(0, Math.max(heldByCounters, heldByRows) - tierNow.capacity);
    const apiEvent = await send(
      agent,
      'GET',
      new URL(`${opts.apiUrl}/events/${hall.id}`),
      undefined,
      undefined,
      () => {},
    );
    const apiTier = (
      apiEvent.body as { tiers?: { id: string; available: number }[] } | undefined
    )?.tiers?.find((t) => t.id === hallTier.id);

    console.log(`\nSeats test: one tier, capacity ${opts.seats}`);
    printCounts(seats, seatBurst, opts.requests);
    console.log(row('capacity', tierNow.capacity));
    console.log(
      row(
        'seats held (counters)',
        heldByCounters,
        `sold ${tierNow.sold} + reserved ${tierNow.reserved}`,
      ),
    );
    console.log(
      row('seats held (booking rows)', heldByRows, `${heldRows._count} PENDING/PAID bookings`),
    );
    console.log(row('API available', apiTier?.available ?? 'n/a', `GET /events/${hall.id}`));
    console.log(row('oversold', oversold, 'max(0, held - capacity)'));
    const expectedSeatWins = Math.min(opts.seats, opts.requests);
    const seatChecks: Check[] = [
      { name: `no overbooking: oversold = ${oversold}`, ok: oversold === 0 },
      {
        name: `counters agree with booking rows (${heldByCounters} = ${heldByRows})`,
        ok: heldByCounters === heldByRows,
      },
      {
        name: `every 201 is a held seat (${seats.created} = ${heldByRows})`,
        ok: seats.created === heldByRows,
      },
      {
        name: `API shows ${apiTier?.available ?? 'n/a'} available = capacity - sold - reserved`,
        ok: apiTier?.available === tierNow.capacity - heldByCounters,
      },
      {
        name: `exactly ${expectedSeatWins} succeeded, the rest got 409 (no seat left unsold)`,
        ok:
          seats.created === expectedSeatWins && seats.conflict === opts.requests - expectedSeatWins,
      },
      {
        name: `every 409 says "${SOLD_OUT}"`,
        ok: (seats.conflictMessages.get(SOLD_OUT) ?? 0) === seats.conflict,
      },
      {
        name: `no 5xx / unexpected statuses (503=${seats.busy}, other=${seats.other})`,
        ok: seats.busy + seats.other === 0,
      },
    ];
    printChecks(seatChecks);

    // ---------- promo test ----------
    const promoBurst = await burst(agent, opts.apiUrl, tokens, {
      tierId: promoTier.id,
      quantity: 1,
      promoCode: promoCode.toLowerCase(), // codes are case-insensitive
    });
    const promoTally = tally(promoBurst.results);
    const promoNow = await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } });
    const promoBookings = await prisma.booking.count({
      where: { promoCodeId: promo.id, status: { in: [BookingStatus.PENDING, BookingStatus.PAID] } },
    });
    console.log(
      `\nPromo test: code ${promoCode} limited to ${opts.promoUses} uses, unlimited seats`,
    );
    printCounts(promoTally, promoBurst, opts.requests);
    console.log(row('promo usedCount', `${promoNow.usedCount}/${promoNow.maxUses}`));
    console.log(row('bookings with the promo', promoBookings));
    const promoChecks: Check[] = [
      {
        name: `limit never exceeded: ${promoBookings} bookings and usedCount ${promoNow.usedCount} <= maxUses ${promoNow.maxUses}`,
        ok: promoNow.usedCount <= promoNow.maxUses && promoBookings <= promoNow.maxUses,
      },
      {
        name: `usedCount agrees with bookings and 201s (${promoNow.usedCount} = ${promoBookings} = ${promoTally.created})`,
        ok: promoNow.usedCount === promoBookings && promoBookings === promoTally.created,
      },
      {
        name: `exactly ${opts.promoUses} succeeded, the rest got 409`,
        ok:
          promoTally.created === opts.promoUses &&
          promoTally.conflict === opts.requests - opts.promoUses,
      },
      {
        name: `every 409 says "${PROMO_EXHAUSTED}"`,
        ok: (promoTally.conflictMessages.get(PROMO_EXHAUSTED) ?? 0) === promoTally.conflict,
      },
      {
        name: `no 5xx / unexpected statuses (503=${promoTally.busy}, other=${promoTally.other})`,
        ok: promoTally.busy + promoTally.other === 0,
      },
    ];
    printChecks(promoChecks);

    // ---------- summary ----------
    const seatsOk = seatChecks.every((c) => c.ok);
    const promoOk = promoChecks.every((c) => c.ok);
    const mark = (ok: boolean) => (ok ? '✅' : '❌');
    console.log('\nSummary');
    console.log(
      `Seats test:  ${opts.requests} concurrent requests → ${seats.created} succeeded (201), ${seats.conflict} rejected (409), other ${seats.busy + seats.other}`,
    );
    console.log(
      `DB check:    capacity=${tierNow.capacity} sold+reserved=${heldByCounters} booked=${heldByRows}  ${mark(seatsOk)} ${oversold === 0 ? 'no overbooking' : `OVERSOLD by ${oversold}`}`,
    );
    console.log(
      `Promo test:  ${opts.requests} concurrent requests → ${promoTally.created} used promo, ${promoTally.conflict} rejected (409), usedCount=${promoNow.usedCount}/${promoNow.maxUses}  ${mark(promoOk)}`,
    );
    process.exitCode = seatsOk && promoOk ? 0 : 1;
  } finally {
    agent.destroy();
    try {
      if (!opts.keep && userIds.length > 0) {
        // Its own try: a cleanup failure must not mask the run's original error.
        try {
          // Bookings reference users and events without cascade; tiers and promos cascade with events.
          await prisma.booking.deleteMany({ where: { eventId: { in: eventIds } } });
          await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
          await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        } catch (err) {
          console.error(
            `Cleanup failed, proof data left behind for run ${runId} (users proof-${runId}-*@example.com, events "Concurrency proof ${runId}: *"): ${(err as Error).message}`,
          );
          process.exitCode = 1;
        }
      } else if (opts.keep) {
        console.log(
          `\n--keep: proof data left in place (run ${runId}, events ${eventIds.join(', ')})`,
        );
      }
    } finally {
      await prisma.$disconnect();
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
