# Event Ticketing Backend

A ticketing API for events with limited seats: NestJS, PostgreSQL, Redis and a small React frontend. Customers browse events, hold seats, pay and ask for refunds. Organizers sell VIP and Regular tiers, issue promo codes with a usage limit, and see what they earned after the platform's 10% fee. The hard requirement is that a 100-seat hall never sells 101 tickets, however many requests arrive at once. Postgres enforces that, and the [proof](#proof-no-overbooking) below shows it.

| Problem from the brief                              | What the system does                                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 120 tickets sold for a 100-seat hall                | Seat counters change only through one conditional `UPDATE`, and a `CHECK` constraint backs it up                         |
| People reserve and never pay                        | A hold lasts 10 minutes and then expires on its own. Each user can have one open hold per event                          |
| VIP / Regular tiers, promo codes with a usage limit | Each tier has its own price and capacity. Promo uses are claimed with the same conditional update as seats               |
| Organizers want sales and earnings after a 10% fee  | A per-event and per-tier report: gross, refunded, fee, net                                                               |
| Refunds are a mess                                  | One written policy in one pure function, a quote endpoint before committing, and full refunds when an event is cancelled |

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React + Vite] -->|/api, same origin| N[nginx :8080<br/>or Vite dev proxy :5173]
  N --> A[NestJS API :3000]
  A -->|Prisma + pg, conditional SQL| P[(PostgreSQL 17<br/>source of truth)]
  A -->|delayed expiry jobs<br/>rate-limit counters| R[(Redis 8<br/>BullMQ)]
  R -->|job fires at expiresAt| W[Expiry worker<br/>in the API process]
  S[Sweeper, every 60 s] -->|releases holds a job missed| P
  W --> P
```

Booking lifecycle:

```mermaid
stateDiagram-v2
  [*] --> PENDING: POST /bookings (seats and promo use held)
  PENDING --> PAID: POST /bookings/:id/pay
  PENDING --> EXPIRED: hold TTL passes (job or sweeper)
  PENDING --> CANCELLED: customer cancels, or the event is cancelled
  PAID --> REFUNDED: refund per policy, or the event is cancelled (100%)
  EXPIRED --> [*]
  CANCELLED --> [*]
  REFUNDED --> [*]
```

Layout: a pnpm workspace with `backend/` (NestJS 12, Prisma 7 with `@prisma/adapter-pg`, BullMQ) and `frontend/` (Vite 8, React 19). The inventory and promo SQL is in `backend/src/bookings/inventory.repository.ts`, and the refund policy is in `backend/src/domain/refund-policy.ts`.

## Setup

### With Docker only (whole app)

Prerequisite: Docker with Compose v2.24 or later.

```bash
docker compose --profile full up --build -d      # postgres, redis, migrate, api, web
docker compose --profile seed run --rm seed      # demo accounts and events (safe to re-run)
```

- App: http://localhost:8080 (nginx serves the frontend and proxies `/api` to the API)
- API: http://localhost:3000/api/v1, Swagger UI: http://localhost:8080/api/docs (also on :3000)
- Health: `/api/v1/health/live` (process) and `/api/v1/health/ready` (Postgres and Redis)
- Every published port (8080, 3000, 5432, 6379) is bound to `127.0.0.1` only, so nothing is reachable from the LAN.
- The browser flow is verified in Chromium.

No `.env` is needed. The `migrate` one-shot runs `prisma migrate deploy` and the API starts only after it succeeds. The API runs with `NODE_ENV=production` behind nginx (`TRUST_PROXY=true`), and with `COOKIE_SECURE=false` because the demo is plain http on localhost; behind TLS, set it to `true`. Its JWT secret comes from `COMPOSE_JWT_ACCESS_SECRET`, which has a fixed local default so the stack starts without editing anything; `JWT_ACCESS_SECRET` from `.env` is ignored by the compose stack. Set your own value for anything other than a local demo. If a `.env` exists, the API also reads tunables such as `HOLD_TTL_MINUTES` from it.

Stop with `docker compose --profile full down`. Add `-v` to also delete the database. That is the way to reset the demo: seeded event dates are fixed when the seed first runs, so on an old volume the demo events eventually move into the past.

### Local development

Prerequisites: Node 24, pnpm 11 (`corepack enable` or `npm i -g pnpm`), Docker.

```bash
cp .env.example .env
docker compose up -d          # only postgres (with a ticketing_test database for e2e) and redis
pnpm install
pnpm db:migrate
pnpm db:seed
pnpm dev                      # API on http://localhost:3000, Swagger at /api/docs
pnpm --filter frontend dev    # frontend on http://localhost:5173, proxies /api to :3000
```

The init script that creates `ticketing_test` only runs on an empty data volume. If e2e tests say the database is missing, run `docker compose down -v` and start again.

### Environment variables (`.env.example`)

| Variable                | Default                    | Purpose                                                                                                                                        |
| ----------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`              | `development`              | `development`, `test` or `production`. In production the refresh cookie defaults to `Secure` and the `change-me` placeholder secret is refused |
| `PORT`                  | `3000`                     | API port                                                                                                                                       |
| `DATABASE_URL`          | local compose Postgres     | Postgres connection string                                                                                                                     |
| `REDIS_URL`             | `redis://localhost:6379/0` | BullMQ queue and rate-limit counters                                                                                                           |
| `JWT_ACCESS_SECRET`     | placeholder                | HMAC secret for access tokens, at least 32 characters                                                                                          |
| `JWT_ACCESS_TTL`        | `900`                      | Access token lifetime, seconds                                                                                                                 |
| `REFRESH_TTL_DAYS`      | `7`                        | Refresh token lifetime, days                                                                                                                   |
| `HOLD_TTL_MINUTES`      | `10`                       | How long an unpaid booking holds its seats                                                                                                     |
| `EXPIRY_WORKER_ENABLED` | `true`                     | Run the BullMQ worker that expires holds on time                                                                                               |
| `SWEEPER_ENABLED`       | `true`                     | Run the every-minute sweeper that catches holds a job missed                                                                                   |
| `PLATFORM_FEE_BPS`      | `1000`                     | Platform fee in basis points (1000 = 10%)                                                                                                      |
| `CURRENCY`              | `BDT`                      | Currency code; all amounts are integer minor units                                                                                             |
| `CORS_ORIGINS`          | `http://localhost:5173`    | Comma-separated allowed browser origins                                                                                                        |
| `THROTTLE_TTL_MS`       | `60000`                    | Rate-limit window                                                                                                                              |
| `THROTTLE_LIMIT`        | `100`                      | Requests per window per user (per IP when anonymous). Auth endpoints have their own limit of 10/min per IP                                     |
| `TRUST_PROXY`           | `false`                    | Set to `true` only behind a trusted proxy, so per-IP limits see the client address                                                             |
| `COOKIE_SECURE`         | `true` in production       | `Secure` flag on the refresh cookie. The compose demo sets `false`, since it serves plain http on localhost                                    |
| `DB_POOL_MAX`           | `10`                       | Postgres connections per API instance (1-100)                                                                                                  |
| `DB_TX_MAX_WAIT_MS`     | `5000`                     | Wait for a pooled connection before the request gets `503`                                                                                     |
| `DB_TX_TIMEOUT_MS`      | `10000`                    | Longest a transaction may run before it is rolled back                                                                                         |

`POSTGRES_PORT`, `REDIS_PORT`, `POSTGRES_USER` and `POSTGRES_PASSWORD` override the compose defaults. `API_PORT`, `WEB_PORT` and `COMPOSE_JWT_ACCESS_SECRET` apply only to the `full` profile.

## Demo accounts

`pnpm db:seed` (or the `seed` compose service) creates these. Every password is `Password123!`. The seed refuses to run when `NODE_ENV=production`.

| Email                                                 | Role                      | What they can do                                                                                  |
| ----------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------- |
| `admin@demo.test`                                     | ADMIN                     | Everything, including creating organizer accounts and seeing every organizer's report             |
| `org1@demo.test`                                      | ORGANIZER (Aurora Events) | Owns Winter Concert and Flash Sale Demo: edit events and tiers, promo codes, cancel, sales report |
| `org2@demo.test`                                      | ORGANIZER (Lakeside Live) | Owns Tech Meetup and Comedy Night                                                                 |
| `alice@`, `bob@`, `carol@`, `dave@`, `erin@demo.test` | CUSTOMER                  | Browse, hold seats, pay, cancel holds, request refunds, see My bookings                           |

Seeded events (all published; dates are relative to the first seed run):

| Event           | Starts in | Tiers                                      | Notes                                                                                       |
| --------------- | --------- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Winter Concert  | 30 days   | VIP 20 × BDT 5,000, Regular 80 × BDT 1,500 | Promo `SAVE20` (20%, 50 uses); `VIP500` (BDT 500 off, 5 uses, VIP only). Full refund window |
| Tech Meetup     | 5 days    | VIP 20 × BDT 800, Regular 100 × BDT 250    | Inside the 50% refund window                                                                |
| Comedy Night    | 36 hours  | VIP 10 × BDT 2,000, Regular 50 × BDT 800   | Inside 48 hours, so not refundable                                                          |
| Flash Sale Demo | 14 days   | Regular 10 × BDT 1,000                     | Small tier, easy to sell out by hand                                                        |

## Proof: no overbooking

`pnpm proof` (`backend/scripts/concurrency-test.ts`) needs the API running and the database reachable. It creates 200 customers and one event with a single 100-seat tier. Each customer then sends one `POST /bookings` for one seat, all at the same moment, over real HTTP. A second round sends 200 bookings with a promo code limited to 10 uses. Afterwards it reads the tier counters and booking rows from the database and `available` from the API, and checks that they agree. It deletes its data at the end and exits non-zero if any check fails.

```bash
pnpm proof                                              # against the local API on :3000
pnpm proof -- --requests 500 --seats 50 --promo-uses 5  # other sizes; --keep leaves the data

# Against the Docker stack, through nginx. The secret must match the container's.
PROOF_API_URL=http://localhost:8080/api/v1 \
JWT_ACCESS_SECRET=local-compose-demo-secret-not-for-deployment \
DATABASE_URL=postgresql://ticketing:ticketing@localhost:5432/ticketing \
pnpm proof
```

The script inserts customers directly and signs their access tokens with `JWT_ACCESS_SECRET`. Logging in 200 users from one IP would hit the auth rate limit (10/min per IP) long before the burst. Only setup skips HTTP: every booking still goes through the JWT, role and per-user throttle guards. It is a development and staging tool, so it refuses to run when `NODE_ENV=production` or when the database or API host is not local (`--force` overrides).

Output against the Docker stack (`docker compose --profile full`, requests through nginx on :8080):

```
Concurrency proof against http://localhost:8080/api/v1
200 distinct customers each send ONE POST /bookings (quantity 1), all at once.

Seats test: one tier, capacity 100
  requests sent                  200
  max in flight                  199   requests on the wire at the same moment
  wall time                  1227 ms
  201 Created                    100
  409 Conflict                   100
                                 100   409 "Not enough tickets available"
  503 busy (retryable)             0
  other statuses                   0
  capacity                       100
  seats held (counters)          100   sold 0 + reserved 100
  seats held (booking rows)      100   100 PENDING/PAID bookings
  API available                    0   GET /events/01a28842-5c44-70ec-92f7-9f82a7070bad
  oversold                         0   max(0, held - capacity)
  [PASS] no overbooking: oversold = 0
  [PASS] counters agree with booking rows (100 = 100)
  [PASS] every 201 is a held seat (100 = 100)
  [PASS] API shows 0 available = capacity - sold - reserved
  [PASS] exactly 100 succeeded, the rest got 409 (no seat left unsold)
  [PASS] every 409 says "Not enough tickets available"
  [PASS] no 5xx / unexpected statuses (503=0, other=0)

Promo test: code PROOFMXSQ4X967X91 limited to 10 uses, unlimited seats
  requests sent                  200
  max in flight                  200   requests on the wire at the same moment
  wall time                   783 ms
  201 Created                     10
  409 Conflict                   190
                                 190   409 "Promo code usage limit reached"
  503 busy (retryable)             0
  other statuses                   0
  promo usedCount              10/10
  bookings with the promo         10
  [PASS] limit never exceeded: 10 bookings and usedCount 10 <= maxUses 10
  [PASS] usedCount agrees with bookings and 201s (10 = 10 = 10)
  [PASS] exactly 10 succeeded, the rest got 409
  [PASS] every 409 says "Promo code usage limit reached"
  [PASS] no 5xx / unexpected statuses (503=0, other=0)

Summary
Seats test:  200 concurrent requests → 100 succeeded (201), 100 rejected (409), other 0
DB check:    capacity=100 sold+reserved=100 booked=100  ✅ no overbooking
Promo test:  200 concurrent requests → 10 used promo, 190 rejected (409), usedCount=10/10  ✅
```

The same script against the API run locally (`node dist/src/main.js` on :3000) gives the same counts: 100 × 201 and 100 × 409 for seats, 10 × 201 and 190 × 409 for the promo, no 5xx, wall times 977 to 1442 ms. With `--requests 500` and `--requests 1000` it still sells exactly 100 seats and 10 promo uses, with no 503s.

**Why it holds.** A seat hold is one statement:

```sql
UPDATE ticket_tiers SET reserved = reserved + $qty
WHERE id = $tierId AND sold + reserved + $qty <= capacity
```

Postgres locks the row for the update and re-evaluates the `WHERE` clause against the latest committed version. Two requests for the last seat cannot both match. Zero rows updated means sold out, and the API answers `409`. Nothing is read first and written later, there is no application lock, and it stays correct with any number of API instances. Promo uses work the same way (`WHERE used_count < max_uses`). `CHECK (sold + reserved <= capacity)` and `CHECK (used_count <= max_uses)` are a second layer in case a future change gets the first one wrong.

**The same test without the guard.** To check that the test can fail, `reserveSeats` and `claimPromo` were temporarily replaced with the obvious read-then-write version (`SELECT` the counters, check in JavaScript, `UPDATE ... SET reserved = <value read + qty>`). This code was never committed. Result (excerpt), exit code 1:

```
Seats test: one tier, capacity 100
  201 Created                    200
  409 Conflict                     0
  seats held (counters)           16   sold 0 + reserved 16
  seats held (booking rows)      200   200 PENDING/PAID bookings
  API available                   84   GET /events/01a2880a-d9a6-75dd-a56e-7ea27f2694f7
  oversold                       100   max(0, held - capacity)
  [FAIL] no overbooking: oversold = 100
  [FAIL] counters agree with booking rows (16 = 200)

Promo test: code PROOFMXSNYY7DIMDO limited to 10 uses, unlimited seats
  201 Created                    119
  409 Conflict                    81
  promo usedCount              10/10
  bookings with the promo        119
  [FAIL] limit never exceeded: 119 bookings and usedCount 10 <= maxUses 10

Summary
Seats test:  200 concurrent requests → 200 succeeded (201), 0 rejected (409), other 0
DB check:    capacity=100 sold+reserved=16 booked=200  ❌ OVERSOLD by 100
Promo test:  200 concurrent requests → 119 used promo, 81 rejected (409), usedCount=10/10  ❌
```

The naive version sold 200 seats in a 100-seat hall. Lost updates left the counter at 16, so the API still advertised 84 free seats. A 10-use code was redeemed 119 times while `usedCount` read 10/10. The `CHECK` constraint never fired, because the counters it checks were themselves wrong. The e2e suite showed the same thing at a smaller scale (50 customers, 10 seats, a 5-use code): the naive version granted 50 holds with `reserved` at 5, and redeemed the 5-use code 46 times. That is why the guard has to live in the `UPDATE`'s `WHERE` clause.

## Tests

```bash
pnpm test                        # backend unit tests, no Docker needed
pnpm test:e2e                    # backend e2e: real Postgres (ticketing_test) and Redis DB 1
pnpm --filter frontend test      # frontend (Vitest + Testing Library)
pnpm lint && pnpm typecheck
```

Last full run: backend unit 6 suites / 42 tests, backend e2e 16 suites / 175 tests, frontend 4 files / 28 tests, all passing. CI (`.github/workflows/ci.yml`) runs all of these against `postgres:17` and `redis:8` service containers, plus a production dependency audit, migrate, seed, build, `pnpm proof` against the built API, and a build of the Docker images.

What the suites cover:

- **Domain (unit):** discount and platform-fee arithmetic in integer minor units, the refund windows at their exact boundaries, env validation.
- **Concurrency (e2e):** 50 customers racing for 10 seats, and for a 5-use promo code. Expiry job and sweeper releasing the same hold (released once). Two sweepers at once. The same `Idempotency-Key` paid twice concurrently (one payment). Paying a hold that expired before the sweeper ran (`410`, seats not double-counted). Two concurrent refunds (one refund). Cancelling an event while a customer pays (never a `PAID` booking on a cancelled event).
- **Rules (e2e):** booking a draft, cancelled or started event (`422`), one open hold per user and event, refund policy and quotes, event cancellation refunds, organizer reports including fee and net, refresh-token rotation and reuse detection, role checks, rate limits, the DB `CHECK` constraints, and the seed.
- **Frontend:** the single-flight token refresh (three concurrent 401s cause one refresh), session handling on refresh failures, the hold countdown, money formatting, and one idempotency key per booking reused across payment retries.

## Decisions

### Assumptions

- Admission is general per tier (for example VIP 20, Regular 80). There are no seat numbers. The brief describes capacity problems, not seat selection, and a seat map would add seat-level locking and a harder UI without fixing anything the client asked about.
- A booking covers one tier and 1 to 10 tickets. A cart with several tiers is out of scope.
- One currency per deployment (`CURRENCY`, default BDT). Money is stored as integers in minor units. All timestamps are `timestamptz` in UTC.
- Payment is a mock that always succeeds. Ticket delivery (QR codes, email) is out of scope.
- Organizers create events through the API or Swagger. The frontend is for customers, plus a read-only sales report for organizers.
- The platform fee is taken from what the customer actually paid, after any discount. The organizer created the promo code, so the organizer bears the discount.

### Key decisions & why

**Overbooking.** Seat counts change only through the conditional `UPDATE` shown in the proof, with `CHECK (sold + reserved <= capacity AND sold >= 0 AND reserved >= 0)` behind it. Each tier has `capacity`, `sold` and `reserved`. The tier capacities may not add up to more than the event's `venueCapacity`, and a tier's capacity cannot drop below `sold + reserved`. Locks are always taken in the same order (event, then promo code, then tier), so the booking, release and cancel paths cannot deadlock each other.

**Holds and expiry.** A hold lasts `HOLD_TTL_MINUTES` (10): long enough to pay, short enough that abandoned seats come back quickly. A partial unique index allows one `PENDING` booking per user and event, so one account cannot tie up a tier with repeated holds. Prisma cannot express a partial index, so `bookings_one_pending_per_user_event` lives in raw SQL in the init migration (with the `CHECK` constraints); check every generated migration to make sure it does not drop it. Expiry has two parts, and Postgres is the source of truth for both:

1. Creating a hold schedules a BullMQ delayed job (`jobId = bookingId`) for `expiresAt`. Paying or cancelling removes it.
2. A sweeper runs every minute and releases any `PENDING` booking past its expiry. It locks one booking at a time with `FOR UPDATE SKIP LOCKED`, in short transactions, so several API instances never release the same hold or wait on each other.

A release is conditional (`WHERE status = 'PENDING'`), so when the job and the sweeper race, only one of them returns the seats. Payment also only succeeds while `expires_at` is later than the API's clock (`new Date()`), and answers `410 Gone` if the hold has lapsed, even when neither the job nor the sweeper has run yet. The sweeper compares against the database's `now()` instead, so the API hosts and Postgres are assumed to share one synchronised clock source (NTP).

_BullMQ over RabbitMQ:_ BullMQ has delayed jobs that can be cancelled by ID, plus a first-party NestJS module. RabbitMQ needs a plugin or a TTL and dead-letter workaround for delays. Redis is already there for rate limiting. _Why not only a cron:_ the job releases seats on time, and the sweeper covers jobs that Redis lost.

**Payment and idempotency.** `POST /bookings/:id/pay` requires an `Idempotency-Key` header, unique per user and key. A retry with the same key returns the original payment instead of charging again, even when both requests arrive at once. A replay returns the booking's current state with the original payment. Pay does not re-check the event's start time: the hold TTL limits that window to at most 10 minutes. In production this endpoint would become a payment provider's webhook.

**Promo codes.** `PERCENT` (1-100) or `FIXED` (minor units), and a price never goes below 0. A code belongs to one event and optionally one tier. Codes are case-insensitive and stored in upper case. Each code has `maxUses` and an optional `validFrom`/`validUntil`. One booking uses one code once, whatever the quantity. The use is claimed when the hold is created, with the same conditional increment as seats. If the hold expires or is cancelled, the use is given back, because nothing was bought. **It is not given back on a refund.** The purchase completed, so the use was consumed. If refunds restored uses, a limited code could be recycled forever: book, refund, book again.

**Refund policy.** Refunds cover a whole booking, based on the time left before the event starts:

| Time before the event                  | Refund                 |
| -------------------------------------- | ---------------------- |
| More than 7 days                       | 100%                   |
| 7 days down to 48 hours                | 50%                    |
| Less than 48 hours, or after the start | Not refundable (`422`) |

The seats always go back on sale, whatever percentage is refunded. `GET /bookings/:id/refund-quote` shows the amount first. A `PENDING` booking is cancelled, not refunded, since no money was taken. The policy is one pure function, `calculateRefund`, so it is easy to test and easy to change.

**Money and the fee.** Integers in minor units everywhere, never floats. `fee = round(netPaid × PLATFORM_FEE_BPS / 10000)`, where `netPaid = paid − refunded`, and `net = netPaid − fee`. Net is a subtraction, so the totals always add up. When a refund happens, the platform gives back its share of the fee in proportion. The report shows, per event and per tier: tickets sold, gross, refunded, fee, net, remaining capacity and active holds. Amounts fit in Postgres `int4` because tier prices are capped at 10,000,000 minor units and quantity at 10.

**Event cancellation.** Every paid booking is refunded 100%, whatever the window, because the customer did nothing wrong. Pending holds are cancelled. Booking and paying take a shared lock on the event row, and cancelling takes an exclusive one. A cancel therefore waits for in-flight payments and then refunds them, so a paid booking can never be left on a cancelled event. Cancel locks all of the event's pending bookings up front, before touching promo codes or tiers, which removes the deadlock with the sweeper and with customer cancels. An organizer or admin can still cancel an event that has already started (with full refunds). That is an escape hatch here; in production it would need a gate.

**Auth and refresh rotation.** Passwords are hashed with argon2id. Access tokens are 15-minute JWTs, sent in the `Authorization` header and kept in memory by the frontend. The refresh token is 32 random bytes with a 7-day lifetime, sent as an `httpOnly`, `SameSite=Strict` cookie on path `/api/v1/auth` (`Secure` in production). Only its SHA-256 hash is stored. Every refresh issues a new token and revokes the old one. If a revoked token comes back, it was probably stolen, so the whole token family is revoked and the user must sign in again. Reuse is detected as far back as revoked tokens are kept (7 days, then they are purged). The frontend makes concurrent refreshes share one request, so normal use in one tab never trips this.

**Roles.** `CUSTOMER` books, pays, cancels and refunds their own bookings. `ORGANIZER` manages their own events, tiers and promo codes, and sees their own reports. `ADMIN` can do everything and creates organizers. Public signup always creates a `CUSTOMER`, so nobody can sign up and start publishing events. Ownership violations return `403`.

**Hardening.**

- Environment variables are validated with Zod at startup. A missing value stops the app, and so does the `change-me` placeholder secret in production.
- Structured `pino` logs carry a request ID, which also appears in every error body: `{ statusCode, error, message, requestId }`.
- `409` means sold out or conflict, `410` an expired hold, `422` a business-rule violation.
- Refunding a booking that is not `PAID` returns `409` (a state conflict, the same answer the losing side of two concurrent refunds gets), while a refund inside the 48-hour window returns `422`.
- `helmet`, a CORS allow-list, and rate limits with counters in Redis, so they hold across instances. The default limit is per user, or per IP when anonymous, and fails open if Redis is down. Auth endpoints have a stricter 10/min per-IP limit that fails closed. `TRUST_PROXY` must be `true` only behind a proxy you control, and the API must not be reachable around it; the compose stack binds every published port to `127.0.0.1` for that reason.
- A configurable connection pool and transaction timeouts (a pool wait returns `503`). Deadlocked or serialization-failed booking transactions are retried twice with jitter.
- Graceful shutdown, `/health/live` and `/health/ready`. The API and web Docker images both run as non-root users.

### What I'd improve with more time

- Run the expiry worker and sweeper as their own deployment, so they scale separately from the HTTP API. Use an outbox (or RabbitMQ) for events such as "booking paid" instead of only in-process calls.
- A real payment provider with signed webhooks and payout reconciliation.
- Per-transaction timeouts for the lock-heavy paths. Today there is one global 10 s limit.
- Pagination for the admin's unfiltered organizer report and for an organizer's own event list. Escape `%` and `_` in the event search.
- Return `503` instead of `500` from the auth rate limiter when Redis is down.
- Retry customer cancel, and the release of the caller's own expired hold during booking, on deadlock. No lock cycle exists for them today, but the retry would cost little.
- Mark holds whose release keeps failing, so the sweeper stops logging the same booking every minute.
- Use the server clock for the frontend countdown, so a skewed client clock does not mislead. Refresh shares the auth rate limit, so heavy reloading can return `429`. The session is kept and a message is shown, but the limit could be split.
- Partial refunds, several tiers per booking, assigned seating, a waitlist that is notified when seats free up.
- Make the `pnpm audit` step in CI blocking again once there is a process for triaging advisories; today it only reports, so a new upstream advisory cannot fail an unrelated change.
- Email verification and password reset. An audit log of inventory changes. Metrics and tracing (OpenTelemetry), and a real deployment.

## API overview

All routes are under `/api/v1`. Interactive docs: **[/api/docs](http://localhost:3000/api/docs)** (Swagger UI; also at http://localhost:8080/api/docs in Docker). Send `Authorization: Bearer <accessToken>`; the refresh token travels as the `rt` cookie.

| Who              | Method and path                                                 | What it does                                                                     |
| ---------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Anyone           | `POST /auth/register`                                           | Create a customer account and sign in                                            |
| Anyone           | `POST /auth/login`                                              | Access token in the body, refresh cookie set                                     |
| Anyone           | `POST /auth/refresh`, `POST /auth/logout`                       | Rotate the refresh cookie / revoke its family                                    |
| Anyone           | `GET /events`, `GET /events/:id`                                | Upcoming published events (paginated, `q` search); detail with tier availability |
| Anyone           | `GET /health/live`, `GET /health/ready`                         | Liveness and readiness                                                           |
| Signed in        | `GET /auth/me`                                                  | Current user                                                                     |
| Customer         | `POST /bookings`                                                | Hold seats on one tier, optional promo code (`409` sold out or promo used up)    |
| Customer         | `POST /bookings/:id/pay`                                        | Mock payment, requires `Idempotency-Key` (`410` if the hold expired)             |
| Customer         | `POST /bookings/:id/cancel`                                     | Cancel a pending hold; seats and promo use go back                               |
| Customer         | `GET /bookings/me`                                              | My bookings, newest first                                                        |
| Customer         | `GET /bookings/:id/refund-quote`, `POST /bookings/:id/refund`   | Quote, then refund per the policy                                                |
| Owner or admin   | `GET /bookings/:id`                                             | One booking                                                                      |
| Organizer, admin | `POST /events`, `PATCH /events/:id`, `POST /events/:id/publish` | Create a draft, edit it, publish it                                              |
| Organizer, admin | `POST /events/:id/tiers`, `PATCH /events/:id/tiers/:tierId`     | Add or edit ticket tiers                                                         |
| Organizer, admin | `POST /events/:id/promo-codes`, `GET /events/:id/promo-codes`   | Create and list promo codes                                                      |
| Organizer, admin | `POST /events/:id/cancel`                                       | Cancel an event: full refunds, holds cancelled                                   |
| Organizer, admin | `GET /organizer/events`                                         | Own events, every status                                                         |
| Organizer, admin | `GET /organizer/report`, `GET /organizer/events/:id/report`     | Sales and earnings after the fee, per event and per tier                         |
| Admin            | `POST /admin/organizers`                                        | Create an organizer account                                                      |

## License

MIT, see [LICENSE](LICENSE).
