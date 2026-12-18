# Event Ticketing Backend

This project is a ticket system for events that have a limited number of seats. It has a NestJS API, a PostgreSQL database, Redis and a small React frontend.

Customers find events, hold seats, pay and ask for refunds. Organizers sell VIP and Regular tickets. They make promo codes that have a usage limit. They see their earnings after the 10% platform fee.

**The most important rule: a hall with 100 seats must not sell 101 tickets.** This rule must stay true when many requests arrive at the same time. PostgreSQL enforces the rule. The [proof](#proof-no-overbooking) shows the result.

| Problem from the brief                          | What the system does                                                                                      |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 120 tickets sold for a hall with 100 seats      | Only one conditional `UPDATE` can change the seat counters. A `CHECK` constraint is a second safety layer |
| Customers hold seats and do not pay             | A hold stops after 10 minutes. Each user can have only one open hold for each event                       |
| VIP and Regular tiers, promo codes with a limit | Each tier has its own price and capacity. The promo limit uses the same conditional update as the seats   |
| Organizers want sales and earnings after a fee  | A report for each event and each tier: gross, refunded, fee and net                                       |
| Refunds are not organized                       | One refund policy in one function. A quote before the refund. A full refund when an event is cancelled    |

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

The life cycle of a booking:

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

The repository is a pnpm workspace with two packages:

- `backend/`: NestJS 12, Prisma 7 with `@prisma/adapter-pg`, and BullMQ.
- `frontend/`: Vite 8 and React 19.

The SQL for seats and promo codes is in `backend/src/bookings/inventory.repository.ts`. The refund policy is in `backend/src/domain/refund-policy.ts`.

## Setup

### Run the full application with Docker

You must have Docker with Compose v2.24 or later.

1. Start the application:

   ```bash
   docker compose --profile full up --build -d      # postgres, redis, migrate, api, web
   ```

2. Load the demo data. You can do this step again with no problem:

   ```bash
   docker compose --profile seed run --rm seed      # demo accounts and events
   ```

The application then uses these addresses:

- **Application:** http://localhost:8080. nginx sends the frontend and sends `/api` requests to the API.
- **API:** http://localhost:3000/api/v1.
- **Swagger UI:** http://localhost:8080/api/docs. It is also on port 3000.
- **Health checks:** `/api/v1/health/live` checks the process. `/api/v1/health/ready` checks PostgreSQL and Redis.
- All published ports (8080, 3000, 5432, 6379) are bound to `127.0.0.1` only. Other computers on the LAN cannot connect to them.
- We tested the browser flow in Chromium.

**You do not need a `.env` file.** The `migrate` service runs `prisma migrate deploy` one time. The API starts only after this step is successful.

The Docker configuration of the API:

- `NODE_ENV=production`.
- `TRUST_PROXY=true`, because the API is behind nginx.
- `COOKIE_SECURE=false`, because the demo uses plain http on localhost. If you use TLS, set it to `true`.
- The JWT secret comes from `COMPOSE_JWT_ACCESS_SECRET`.
  - This variable has a fixed local default, so the stack starts without changes.
  - The stack ignores `JWT_ACCESS_SECRET` in `.env`.
- If a `.env` file exists, the API also reads settings such as `HOLD_TTL_MINUTES` from it.

> **WARNING:** Use your own value for `COMPOSE_JWT_ACCESS_SECRET` if you use the stack for something other than a local demo. The default value is public.

- **To stop the application**, run `docker compose --profile full down`.
- **To also delete the database**, add `-v`.
- **Use `-v` to reset the demo.** The seed sets the event dates when it runs for the first time. On an old volume, the demo events will move into the past.

### Local development

You must have Node 24, pnpm 11 and Docker. To get pnpm, run `corepack enable` or `npm i -g pnpm`.

1. Copy the example environment file:

   ```bash
   cp .env.example .env
   ```

2. Start PostgreSQL and Redis. PostgreSQL also gets a `ticketing_test` database for the e2e tests:

   ```bash
   docker compose up -d
   ```

3. Install the packages, apply the migrations and load the demo data:

   ```bash
   pnpm install
   pnpm db:migrate
   pnpm db:seed
   ```

4. Start the API on http://localhost:3000. Swagger is at `/api/docs`:

   ```bash
   pnpm dev
   ```

5. Start the frontend on http://localhost:5173. It sends `/api` requests to port 3000:

   ```bash
   pnpm --filter frontend dev
   ```

> The script that makes `ticketing_test` runs only on an empty data volume. If the e2e tests cannot find the database, run `docker compose down -v` and start again.

### Environment variables (`.env.example`)

| Variable                | Default                    | Purpose                                                                                                                                                                           |
| ----------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`              | `development`              | `development`, `test` or `production`. In production, the refresh cookie is `Secure` by default and the API refuses the `change-me` secret                                        |
| `PORT`                  | `3000`                     | The port of the API                                                                                                                                                               |
| `DATABASE_URL`          | local compose Postgres     | The PostgreSQL connection string                                                                                                                                                  |
| `REDIS_URL`             | `redis://localhost:6379/0` | The Redis server for the BullMQ queue and the rate-limit counters                                                                                                                 |
| `JWT_ACCESS_SECRET`     | placeholder                | The HMAC secret for access tokens. It must have a minimum of 32 characters                                                                                                        |
| `JWT_ACCESS_TTL`        | `900`                      | The life of an access token, in seconds                                                                                                                                           |
| `REFRESH_TTL_DAYS`      | `7`                        | The life of a refresh token, in days                                                                                                                                              |
| `HOLD_TTL_MINUTES`      | `10`                       | The time that an unpaid booking holds its seats                                                                                                                                   |
| `EXPIRY_WORKER_ENABLED` | `true`                     | Runs the BullMQ worker that stops holds at the correct time                                                                                                                       |
| `SWEEPER_ENABLED`       | `true`                     | Runs the sweeper. Each minute, the sweeper releases the holds that a job did not release                                                                                          |
| `PLATFORM_FEE_BPS`      | `1000`                     | The platform fee in basis points (1000 = 10%)                                                                                                                                     |
| `CURRENCY`              | `BDT`                      | The currency code. All amounts are integers in minor units                                                                                                                        |
| `CORS_ORIGINS`          | `http://localhost:5173`    | The browser origins that the API accepts, with a comma between them                                                                                                               |
| `THROTTLE_TTL_MS`       | `60000`                    | The time window of the rate limit                                                                                                                                                 |
| `THROTTLE_LIMIT`        | `100`                      | The maximum requests in each window for each endpoint and each user, or each IP address if there is no user. Each auth endpoint has a limit of 10 each minute for each IP address |
| `TRUST_PROXY`           | `false`                    | Set it to `true` only behind a proxy that you trust. Then the per-IP limits use the address of the client                                                                         |
| `COOKIE_SECURE`         | `true` in production       | The `Secure` flag on the refresh cookie. The compose demo sets `false` because it uses plain http on localhost                                                                    |
| `DB_POOL_MAX`           | `10`                       | The number of PostgreSQL connections for each API instance (1 to 100)                                                                                                             |
| `DB_TX_MAX_WAIT_MS`     | `5000`                     | The maximum wait for a connection from the pool. After this time, the request gets `503`                                                                                          |
| `DB_TX_TIMEOUT_MS`      | `10000`                    | The maximum time of a transaction. After this time, the database cancels the transaction                                                                                          |

`POSTGRES_PORT`, `REDIS_PORT`, `POSTGRES_USER` and `POSTGRES_PASSWORD` change the compose defaults. `API_PORT`, `WEB_PORT` and `COMPOSE_JWT_ACCESS_SECRET` apply only to the `full` profile.

## Demo accounts

`pnpm db:seed` and the `seed` compose service make these accounts. **The password of each account is `Password123!`.** The seed does not run when `NODE_ENV=production`.

| Email                                                 | Role                      | Permissions                                                                                                                  |
| ----------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `admin@demo.test`                                     | ADMIN                     | All organizer operations on all events. Makes organizer accounts and sees the reports of all organizers. Cannot book tickets |
| `org1@demo.test`                                      | ORGANIZER (Aurora Events) | Owns Winter Concert and Flash Sale Demo. Can edit events and tiers, make promo codes, cancel events and see the sales report |
| `org2@demo.test`                                      | ORGANIZER (Lakeside Live) | Owns Tech Meetup and Comedy Night                                                                                            |
| `alice@`, `bob@`, `carol@`, `dave@`, `erin@demo.test` | CUSTOMER                  | Can find events, hold seats, pay, cancel holds, ask for refunds and see My bookings                                          |

The seed publishes these events. The dates are relative to the first seed run:

| Event           | Starts in | Tiers                                      | Notes                                                                                             |
| --------------- | --------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Winter Concert  | 30 days   | VIP 20 × BDT 5,000, Regular 80 × BDT 1,500 | Promo `SAVE20` (20%, 50 uses). Promo `VIP500` (BDT 500 off, 5 uses, VIP only). Full refund window |
| Tech Meetup     | 5 days    | VIP 20 × BDT 800, Regular 100 × BDT 250    | In the 50% refund window                                                                          |
| Comedy Night    | 36 hours  | VIP 10 × BDT 2,000, Regular 50 × BDT 800   | Less than 48 hours before the start, thus no refund                                               |
| Flash Sale Demo | 14 days   | Regular 10 × BDT 1,000                     | A small tier. You can sell all the tickets by hand                                                |

## Proof: no overbooking

`pnpm proof` runs `backend/scripts/concurrency-test.ts`. The API must run and the script must be able to connect to the database.

The script does these steps:

1. It makes 200 customers and one event with one tier of 100 seats.
2. Each customer sends one `POST /bookings` for one seat. All requests go at the same time, over real HTTP.
3. A second round sends 200 bookings with a promo code that has a limit of 10 uses.
4. It reads the tier counters and the booking rows from the database, and `available` from the API. It makes sure that these values agree.
5. It deletes its data. If a check fails, it stops with a non-zero exit code.

```bash
pnpm proof                                              # against the local API on :3000
pnpm proof -- --requests 500 --seats 50 --promo-uses 5  # other sizes; --keep leaves the data

# Against the Docker stack, through nginx. The secret must match the container's.
PROOF_API_URL=http://localhost:8080/api/v1 \
JWT_ACCESS_SECRET=local-compose-demo-secret-not-for-deployment \
DATABASE_URL=postgresql://ticketing:ticketing@localhost:5432/ticketing \
pnpm proof
```

- The script adds the customers directly to the database. It signs their access tokens with `JWT_ACCESS_SECRET`.
- **The reason:** 200 logins from one IP address would hit the login rate limit (10 each minute for each IP address) before the test starts.
- **Only the setup does not use HTTP.** Each booking goes through the JWT guard, the role guard and the per-user rate limit.

> **The script is a tool for development and staging only.** It does not run when `NODE_ENV=production`. It also does not run when the database host or the API host is not local. To override this, use `--force`.

The output against the Docker stack (`docker compose --profile full`, requests through nginx on port 8080):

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

We also ran the script against a local API (`node dist/src/main.js` on port 3000). The counts were the same:

- Seats: 100 × 201 and 100 × 409.
- Promo: 10 × 201 and 190 × 409.
- No 5xx. The wall times were 977 to 1442 ms.

With `--requests 500` and `--requests 1000`, the API also sold exactly 100 seats and 10 promo uses, with no 503 errors.

### Why the guard works

One statement makes a seat hold:

```sql
UPDATE ticket_tiers SET reserved = reserved + $qty
WHERE id = $tierId AND sold + reserved + $qty <= capacity
```

PostgreSQL locks the row for the update. Then it examines the `WHERE` clause again against the latest committed row. Thus two requests for the last seat cannot both match.

- If no row changes, the tier is sold out and the API sends `409`.
- The code does not read a value first and write it later.
- There is no application lock.
- The guard stays correct with any number of API instances.

Promo uses work in the same way (`WHERE used_count < max_uses`). `CHECK (sold + reserved <= capacity)` and `CHECK (used_count <= max_uses)` are a second layer of safety. They stop a future error in the first layer.

### The same test without the guard

We did a test to make sure that the proof can fail. We temporarily replaced `reserveSeats` and `claimPromo` with a read-then-write version. That version reads the counters with `SELECT`, checks them in JavaScript, then writes them with `UPDATE ... SET reserved = <value read + qty>`. We did not commit this code. The result (excerpt), exit code 1:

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

**The read-then-write version sold 200 seats in a hall with 100 seats.** Some updates were lost, so the counter showed 16. Thus the API showed 84 free seats. A code with a limit of 10 uses was used 119 times, but `usedCount` showed 10/10.

The `CHECK` constraint did not stop this, because the counters were incorrect. The e2e suite showed the same problem on a smaller scale: 50 customers, 10 seats and a code with 5 uses. The read-then-write version gave 50 holds with `reserved` at 5, and the code was used 46 times. **For this reason, the guard must be in the `WHERE` clause of the `UPDATE`.**

## Tests

```bash
pnpm test                        # backend unit tests, no Docker needed
pnpm test:e2e                    # backend e2e: real Postgres (ticketing_test) and Redis DB 1
pnpm --filter frontend test      # frontend (Vitest + Testing Library)
pnpm lint && pnpm typecheck
```

The last full run passed:

- Backend unit tests: 6 suites, 42 tests.
- Backend e2e tests: 16 suites, 175 tests.
- Frontend tests: 4 files, 28 tests.

**CI** (`.github/workflows/ci.yml`) runs all of these tests with `postgres:17` and `redis:8` service containers. CI also runs a production dependency audit, the migrations, the seed, the build and `pnpm proof` against the built API. It also builds the Docker images.

The test suites examine these areas:

- **Domain (unit tests):** the discount and platform-fee calculations in integer minor units. The refund windows at their exact limits. The validation of the environment variables.
- **Concurrency (e2e tests):**
  - 50 customers try to get 10 seats. 50 customers try to use a promo code with 5 uses.
  - The expiry job and the sweeper release the same hold. The hold is released one time only.
  - Two sweepers run at the same time.
  - Two payments with the same `Idempotency-Key` at the same time. The result is one payment.
  - A payment for a hold that expired before the sweeper ran. The result is `410`, and the seats are not counted two times.
  - Two refunds at the same time. The result is one refund.
  - An event is cancelled while a customer pays. A `PAID` booking never stays on a cancelled event.
- **Rules (e2e tests):** a booking on a draft, cancelled or started event (`422`). One open hold for each user and event. The refund policy and quotes. Refunds for cancelled events. Organizer reports with the fee and net. The rotation of refresh tokens and the detection of reuse. Role checks. Rate limits. The database `CHECK` constraints. The seed.
- **Frontend:** one token refresh for many requests (three 401 responses at the same time cause one refresh). The session when a refresh fails. The hold countdown. The money format. One idempotency key for each booking, used again for each payment retry.

## Decisions

### Assumptions

- **Admission is general for each tier (for example VIP 20, Regular 80).** There are no seat numbers. The brief describes capacity problems, not seat selection. A seat map would add seat-level locks and a more complex UI. It would not solve a problem from the brief.
- **A booking is for one tier and 1 to 10 tickets.** A cart with many tiers is out of scope.
- **Each deployment uses one currency (`CURRENCY`, default BDT).** The database keeps money as integers in minor units. All timestamps are `timestamptz` in UTC.
- **The payment is a mock that is always successful.** Ticket delivery (QR codes, email) is out of scope.
- **Organizers make events through the API or Swagger.** The frontend is for customers. It also has a read-only sales report for organizers.
- **The platform fee is a percentage of the amount that the customer paid, after the discount.** The organizer made the promo code, so the organizer pays for the discount.

### Key decisions & why

#### Overbooking

Only the conditional `UPDATE` in the proof can change the seat counts. `CHECK (sold + reserved <= capacity AND sold >= 0 AND reserved >= 0)` is a second layer.

Each tier has `capacity`, `sold` and `reserved`. The sum of the tier capacities must not be more than the `venueCapacity` of the event. The capacity of a tier cannot decrease below `sold + reserved`.

The code always takes locks in the same sequence: the event, then the promo code, then the tier. Thus the booking, release and cancel operations cannot cause a deadlock.

#### Holds and expiry

A hold lasts for `HOLD_TTL_MINUTES` (10). This is sufficient time to pay. It is also a short time, so seats that customers do not pay for come back quickly.

A partial unique index permits one `PENDING` booking for each user and event. Thus one account cannot block a tier with many holds.

Prisma cannot show a partial index in its schema. Thus `bookings_one_pending_per_user_event` is in raw SQL in the first migration, with the `CHECK` constraints.

> **CAUTION:** Examine each new generated migration. Make sure that it does not remove the index `bookings_one_pending_per_user_event`.

Expiry has two parts. PostgreSQL is the source of truth for the two parts:

1. When the API makes a hold, it adds a BullMQ delayed job (`jobId = bookingId`) for `expiresAt`. A payment or a cancellation removes the job.
2. A sweeper runs each minute. It releases each `PENDING` booking after its expiry time. It locks one booking at a time with `FOR UPDATE SKIP LOCKED`, in short transactions. Thus two API instances never release the same hold, and they do not wait for each other.

A release is conditional (`WHERE status = 'PENDING'`). If the job and the sweeper run at the same time, only one of them gives back the seats.

A payment is successful only if `expires_at` is later than the clock of the API (`new Date()`). If the hold time is finished, the API sends `410 Gone`. This is also true when the job and the sweeper have not run yet. The sweeper uses the `now()` clock of the database. Thus the API hosts and PostgreSQL must use one synchronized clock source (NTP).

**Why BullMQ and not RabbitMQ:** BullMQ has delayed jobs that you can cancel by ID. It also has an official NestJS module. RabbitMQ needs a plugin, or a TTL and dead-letter configuration, for delays. Redis is already necessary for the rate limits.

**Why not only a cron job:** The job releases the seats at the correct time. The sweeper releases the holds of jobs that Redis lost.

#### Payment and idempotency

`POST /bookings/:id/pay` must have an `Idempotency-Key` header. The key is unique for each user. If a client sends the same key again, the API sends back the first payment. It does not charge again. This is also true when two requests arrive at the same time.

A repeated request gets the current state of the booking and the first payment. A payment does not examine the start time of the event again. The hold time limits this period to a maximum of 10 minutes. In production, a webhook from a payment provider would replace this endpoint.

#### Promo codes

There are two types of code:

- `PERCENT`: a discount from 1 to 100 percent.
- `FIXED`: a discount in minor units.

A price never goes below 0. A code is for one event, and optionally for one tier. Codes are not case-sensitive. The database keeps them in upper case. Each code has `maxUses`, and optionally `validFrom` and `validUntil`.

A booking uses one code one time, for all of its tickets. The API takes the use when it makes the hold, with the same conditional increment as the seats. If the hold expires or the customer cancels it, the use comes back, because the customer did not buy anything.

> **The use does not come back after a refund.** The purchase was complete, so the code was used. If refunds gave back uses, a customer could use a limited code again and again: book, get a refund, book again.

#### Refund policy

A refund is for the full booking. The percentage depends on the time before the event starts:

| Time before the event                  | Refund            |
| -------------------------------------- | ----------------- |
| More than 7 days                       | 100%              |
| From 7 days to 48 hours                | 50%               |
| Less than 48 hours, or after the start | No refund (`422`) |

The seats always go back on sale, for all refund percentages. `GET /bookings/:id/refund-quote` shows the amount before the refund. A `PENDING` booking gets a cancellation, not a refund, because the customer did not pay.

The policy is one pure function, `calculateRefund`. Thus it is easy to test and easy to change.

#### Money and the fee

All amounts are integers in minor units. The code never uses floating-point numbers for money.

- `fee = round(netPaid × PLATFORM_FEE_BPS / 10000)`
- `netPaid = paid − refunded`
- `net = netPaid − fee`

The API calculates and rounds the fee for each tier. The fee of an event is the sum of its tier fees. Thus it can be different by one minor unit from the fee of the event total.

Net is a subtraction, so the totals always agree. After a refund, the platform gives back its part of the fee in proportion to the refund.

The report shows these values for each event and each tier: tickets sold, gross, refunded, fee, net, the remaining capacity and the active holds. The amounts fit in a PostgreSQL `int4`. A tier price has a maximum of 10,000,000 minor units, and the quantity has a maximum of 10.

#### Event cancellation

Each paid booking gets a 100% refund, for all refund windows, because the customer did nothing wrong. The pending holds are cancelled.

A booking and a payment take a shared lock on the event row. A cancellation takes an exclusive lock. Thus a cancellation waits for the payments that are in progress, then refunds them. **A paid booking can never stay on a cancelled event.**

A cancellation locks all the pending bookings of the event first, before it changes promo codes or tiers. This prevents a deadlock with the sweeper and with cancellations from customers.

An organizer or an admin can cancel an event that has started, with full refunds. This is an emergency function in this project. In production, it must have an additional check.

#### Auth and refresh rotation

- The database keeps passwords as argon2id hashes.
- Access tokens are JWTs with a life of 15 minutes. The client sends them in the `Authorization` header. The frontend keeps them in memory only.
- The refresh token is 32 random bytes with a life of 7 days. It is an `httpOnly`, `SameSite=Strict` cookie on the path `/api/v1/auth`. In production, it is also `Secure`.
- The database keeps only the SHA-256 hash of the refresh token.

Each refresh makes a new token and cancels the old token. If a client sends a cancelled token again, a thief possibly has it. Thus the API cancels the full token family, and the user must sign in again.

The API can find reuse while it keeps the cancelled tokens. It keeps them for 7 days, then deletes them. In the frontend, many refresh requests at the same time share one request. Thus normal use in one tab does not cause a reuse alarm.

#### Roles

- `CUSTOMER`: books, pays, cancels and gets refunds for their own bookings.
- `ORGANIZER`: manages their own events, tiers and promo codes, and sees their own reports.
- `ADMIN`: can do all organizer operations on all events, and makes organizer accounts. An admin cannot book tickets. The booking endpoints are for customers only.

A public sign-up always makes a `CUSTOMER`. Thus a person cannot sign up and then publish events. If a user tries to change an item that another user owns, the API sends `403`.

#### Hardening

- Zod validates the environment variables when the application starts. If a value is missing, the application does not start. In production, the `change-me` placeholder secret also stops the application.
- Each `pino` log line has a request ID. Each error body also has the request ID: `{ statusCode, error, message, requestId }`.
- `409` means sold out or a conflict. `410` means an expired hold. `422` means that a business rule stops the operation.
- A refund for a booking that is not `PAID` gets `409`. This is a state conflict. The losing request of two refunds at the same time gets the same answer. A refund in the 48-hour window gets `422`.
- The API uses `helmet`, a CORS allow-list and rate limits. The rate-limit counters are in Redis, thus the limits apply across all instances.
- The default limit is for each endpoint and each user, or each IP address if there is no user. For example, a user can send 100 `POST /bookings` and also 100 `GET /bookings/me` in one minute. If Redis is not available, the default limit lets requests through.
- Each auth endpoint (`register`, `login`, `refresh`) has a stricter limit: 10 each minute for each IP address. This limit always uses the IP address, also when the request has a token. If Redis is not available, this limit stops requests.
- Set `TRUST_PROXY` to `true` only behind a proxy that you control. Clients must not be able to connect to the API around the proxy. For this reason, the compose stack binds all published ports to `127.0.0.1`.
- The connection pool and the transaction timeouts are configurable. A long wait for a connection gets `503`. If a booking transaction has a deadlock or a serialization failure, the API tries it two more times, with a random delay.
- The API stops gracefully. It has `/health/live` and `/health/ready`. The API and web Docker images do not run as root.

### What I'd improve with more time

- **Run the expiry worker and the sweeper as a separate deployment.** Then they scale separately from the HTTP API. Use an outbox (or RabbitMQ) for events such as "booking paid". Today these are only in-process calls.
- **Use a real payment provider with signed webhooks and payout reconciliation.**
- **Use a separate timeout for each transaction on the paths that use many locks.** Today there is one global limit of 10 seconds.
- **Add pagination to the unfiltered organizer report of the admin and to the event list of an organizer.** Escape `%` and `_` in the event search.
- **Send `503`, not `500`, from the auth rate limit when Redis is not available.**
- **Try again after a deadlock in two operations:** a customer cancellation, and the release of an expired hold during a booking. No lock cycle exists for these operations today, but the retry is not expensive.
- **Mark the holds that the sweeper cannot release.** Then the sweeper stops a log message for the same booking each minute.
- **Use the clock of the server for the countdown in the frontend.** Then an incorrect client clock does not show an incorrect time.
- **Separate the rate limit of the token refresh from the auth rate limit.** Today, many page reloads can cause `429`. The frontend keeps the session and shows a message.
- **Add partial refunds, many tiers in one booking and assigned seats.** Add a waitlist that tells customers about free seats.
- **Make the `pnpm audit` step in CI block the build again, when there is a process to examine advisories.** Today it only reports, so a new advisory cannot fail an unrelated change.
- **Add email verification and password reset.** Add an audit log of inventory changes. Add metrics and tracing (OpenTelemetry), and a real deployment.

## API overview

All routes start with `/api/v1`. The interactive documentation is at **[/api/docs](http://localhost:3000/api/docs)** (Swagger UI). In Docker, it is also at http://localhost:8080/api/docs.

Send `Authorization: Bearer <accessToken>` with each request. The refresh token goes in the `rt` cookie.

| Who              | Method and path                                                 | Function                                                                                                  |
| ---------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Anyone           | `POST /auth/register`                                           | Makes a customer account and signs in                                                                     |
| Anyone           | `POST /auth/login`                                              | Sends the access token in the body and sets the refresh cookie                                            |
| Anyone           | `POST /auth/refresh`, `POST /auth/logout`                       | Replaces the refresh cookie, or cancels its token family                                                  |
| Anyone           | `GET /events`, `GET /events/:id`                                | Lists the published future events (with pages and `q` search). Shows one event with tier availability     |
| Anyone           | `GET /health/live`, `GET /health/ready`                         | Liveness and readiness                                                                                    |
| Signed in        | `GET /auth/me`                                                  | Shows the current user                                                                                    |
| Customer         | `POST /bookings`                                                | Holds seats on one tier, with an optional promo code (`409` if sold out or if the promo has no uses left) |
| Customer         | `POST /bookings/:id/pay`                                        | Mock payment. Needs `Idempotency-Key` (`410` if the hold expired)                                         |
| Customer         | `POST /bookings/:id/cancel`                                     | Cancels a pending hold. The seats and the promo use come back                                             |
| Customer         | `GET /bookings/me`                                              | Lists my bookings, newest first                                                                           |
| Customer         | `GET /bookings/:id/refund-quote`, `POST /bookings/:id/refund`   | Shows a quote, then makes a refund as the policy specifies                                                |
| Owner or admin   | `GET /bookings/:id`                                             | Shows one booking                                                                                         |
| Organizer, admin | `POST /events`, `PATCH /events/:id`, `POST /events/:id/publish` | Makes a draft, changes it and publishes it                                                                |
| Organizer, admin | `POST /events/:id/tiers`, `PATCH /events/:id/tiers/:tierId`     | Adds or changes ticket tiers                                                                              |
| Organizer, admin | `POST /events/:id/promo-codes`, `GET /events/:id/promo-codes`   | Makes and lists promo codes                                                                               |
| Organizer, admin | `POST /events/:id/cancel`                                       | Cancels an event: full refunds, and all holds are cancelled                                               |
| Organizer, admin | `GET /organizer/events`                                         | Lists the events of the organizer, in all states                                                          |
| Organizer, admin | `GET /organizer/report`, `GET /organizer/events/:id/report`     | Sales and earnings after the fee, for each event and each tier                                            |
| Admin            | `POST /admin/organizers`                                        | Makes an organizer account                                                                                |

## License

MIT, see [LICENSE](LICENSE).
