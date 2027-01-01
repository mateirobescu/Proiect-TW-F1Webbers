# Architecture — Event Ticketing and Reservations

> Course: Web Technologies 2026–2027 · Team: F1Webbers
> Written for M1, kept up to date since · Describes the application as of 2027-01-01
> Requirements: [`requirements.md`](requirements.md) (FR-*, INV-*, W*.*, decisions D1–D7)

This document turns the requirements into a concrete design: components, data model, concurrency strategy, API, security, frontend and delivery. The decisions behind the two packages, with their experiments, are in `docs/adr/`.

---

## 1. System overview

```mermaid
flowchart LR
  B[Browser<br/>React + Vite SPA] -- "HTTPS JSON + httpOnly cookie" --> A
  subgraph S[Node.js process]
    A[Express API<br/>routes → services]
    W[Expiry sweeper<br/>in-process timer]
    P[PaymentProvider<br/>interface]
    A --- P
    W --- A
  end
  A -- "Sequelize / SQL" --> D[(PostgreSQL)]
  W -- "SQL" --> D
  P -. "default" .-> M[Mock provider<br/>in-process]
  P -. "opt-in" .-> X[Stripe test mode]
```

- **SPA** (React + Vite, React Router): all UI; never the enforcement point for rules.
- **API** (Express, ES modules): authentication, authorization, validation, business rules, transactions.
- **Sweeper:** a timer inside the API process that expires stale holds in batches. Correctness never depends on it (D4): every guarded write also checks `expires_at`.
- **PaymentProvider:** an interface with a mock adapter (default) and a Stripe test-mode adapter (opt-in) (D2).
- **PostgreSQL:** the source of truth and the enforcement point for integrity (D5). Started with `docker-compose`.

Single deployable backend, no microservices. Production mode: `vite build` output is served by Express as static files, so one `node` process plus PostgreSQL is the whole system.

## 2. Repository layout

```
/
├── README.md  .env.example  docker-compose.yml  package.json  (npm workspaces)
├── docs/                     requirements, architecture, adr/, testing, capacity, ai-usage, packages/
├── server/
│   ├── src/
│   │   ├── app.js            Express app factory (no listen; used by tests)
│   │   ├── server.js         entry: config, db, sweeper, listen
│   │   ├── config/           env parsing + validation
│   │   ├── db/               sequelize instance, models/, migrations/, seeders/
│   │   ├── domain/           pure logic: state machines, layout validator/materializer, errors
│   │   ├── cli/              command-line tools (grant the first admin)
│   │   ├── services/         transactional use cases (auth, events, reservations, tickets, audit, admin)
│   │   ├── tickets/          the ticket PDF
│   │   ├── payments/         provider interface, mock adapter, stripe adapter
│   │   ├── http/             routes/, middleware/ (session, sameOrigin, validate, errors, requestId, rateLimit)
│   │   └── jobs/             expiry sweeper
│   └── test/                 unit/, integration/, concurrency/, helpers/
├── client/
│   └── src/                  pages/, components/ (SeatMap, Countdown, …), api/, auth/, routes
├── shared/                   Zod schemas used by both sides (seat layout, hold request, pagination query)
└── load/                     load test: data, workload, runner, results
```

`shared/` is an npm workspace package written in plain JavaScript. Its main use is the **seat-layout schema**: the server validates organizer input with it, and the SPA uses the same schema for the live layout preview and form errors, so there is one definition of a valid layout. The server remains the authority; client-side validation is only for feedback.

Layering rule: **routes** parse/validate and call a **service**; services own transactions and call **domain** functions and the **audit** service; only services touch models. Domain code has no I/O, so it is unit-testable without a database.

## 3. Data model

### 3.1 Entities

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ events : organizes
  users ||--o{ reservations : makes
  events ||--o{ seats : "materialized from layout"
  events ||--o{ reservations : receives
  reservations ||--o{ tickets : "holds, then issues"
  seats ||--o{ tickets : "allocated by"
  reservations ||--o{ payments : "paid by"
  audit_log }o--|| users : "actor (nullable = system)"
```

All primary keys are UUIDs (`audit_log.id` is a `bigserial` so order is meaningful). Money is stored as integer minor units (`*_cents`). Timestamps are `timestamptz`.

### 3.2 Tables

**users** — `id`, `first_name`, `last_name` (1 to 60 characters), `email` (unique, `citext`), `password_hash`, `role` (`ATTENDEE|ORGANIZER|ADMIN`), `is_active`, `created_at`.

**sessions** — `id`, `user_id` → users, `token_hash` (unique; the cookie holds a random token, the DB only its hash), `created_at`, `expires_at`, `revoked_at`.

**events** — `id`, `organizer_id` → users, `title`, `description`, `venue`, `starts_at`, `status` (`DRAFT|PUBLISHED|CLOSED|CANCELLED`), `layout` (`jsonb`), `layout_version`, `created_at`, `updated_at`, `published_at`.
`starts_at` is `NOT NULL`; a non-`DRAFT` event must have `published_at`; `layout` must be a JSON object. Indexes on `(status, starts_at)` and `organizer_id`.
`CLOSED` is never written: a published event counts as closed from the instant it starts, computed from the clock (`eventStatus` in `domain/events.js`), so no job has to flip it in time.

**seats** — `id`, `event_id` → events, `section_id`, `row_label`, `seat_number`, `price_cents`.
Constraints: `UNIQUE (event_id, section_id, row_label, seat_number)`; `UNIQUE (id, event_id)` (target of composite FKs). `STANDING` seats use `row_label = ''` and numbers `1..capacity`. Rows are created when the event is published (and when seats are added later). Display id such as `A-B-7` is derived, not stored.

**reservations** — `id`, `user_id` → users, `event_id` → events, `status` (`HELD|CONFIRMED|EXPIRED|CANCELLED`), `expires_at`, `total_cents`, `idempotency_key`, `created_at`, `updated_at`, `confirmed_at`, `cancelled_at`, `cancelled_by`.
`expires_at` is `NOT NULL`. Constraints: `UNIQUE (id, event_id)`, `UNIQUE (id, user_id)` and `UNIQUE (id, status)` (targets of the tickets' composite foreign keys); `UNIQUE (user_id, idempotency_key)`; `expires_at > created_at`; `CONFIRMED` requires `confirmed_at` and `CANCELLED` requires `cancelled_at`. Indexes: `(user_id, status)`, partial `(expires_at) WHERE status = 'HELD'` (sweeper), `(event_id, status)`.

**tickets** — one row per seat of a reservation; it is both the **seat allocation** and, once confirmed, the user's ticket. This is the heart of CON.
`id`, `reservation_id`, `seat_id`, `event_id`, `owner_id`, `code` (unique, random), `price_cents` (snapshot at hold time), `reservation_status` (copy of the reservation's status), `status` (`HELD|VALID|EXPIRED|CANCELLED`, generated from it), `created_at`. Issue and cancellation times are the reservation's `confirmed_at` and `cancelled_at`. `checked_in_at` and `checked_in_by` say when the ticket was used and who checked it: both or neither, and only for an issued ticket (check constraints).
- Created in the **hold** transaction with status `HELD`. A `HELD` row blocks its seat but is **not a ticket to the user**: the API hides it from ticket lists and never exposes its `code` until the status is `VALID`.
- `FOREIGN KEY (seat_id, event_id) → seats (id, event_id)` and `FOREIGN KEY (reservation_id, event_id) → reservations (id, event_id)`: a reservation can only hold seats of its own event (**INV-2**).
- **`CREATE UNIQUE INDEX ... ON tickets (seat_id) WHERE status IN ('HELD','VALID')`**: at most one live allocation per seat (**INV-1**).
- `FOREIGN KEY (reservation_id, owner_id) → reservations (id, user_id)`: a ticket's owner is always its reservation's user, so ownership cannot drift (**INV-6**).
- `UNIQUE (reservation_id, seat_id)`: no duplicate rows for one hold (**INV-3/INV-4**). `code` defaults to a random value.
- Ticket status always follows its reservation (`HELD→HELD`, `CONFIRMED→VALID`, `EXPIRED→EXPIRED`, `CANCELLED→CANCELLED`) by construction: `FOREIGN KEY (reservation_id, reservation_status) → reservations (id, status) ON UPDATE CASCADE` copies every status change onto the tickets, and `status` is a generated column. Services update only the reservation, so a bug cannot leave a seat blocked by a dead reservation or free under a live one.
- Foreign keys to seats use `ON DELETE RESTRICT`: a seat with a live allocation cannot be deleted (**INV-7**).
- Indexes: `(owner_id, status)`, `(reservation_id)`, `(event_id, status)`.

**payments** — `id`, `reservation_id`, `provider` (`mock|stripe`), `provider_ref`, `idempotency_key` (unique), `amount_cents`, `status` (`PENDING|SUCCEEDED|FAILED|REFUNDED`), `created_at`, `updated_at`. A partial unique index allows at most one `SUCCEEDED` payment per reservation.

**settings** — one row with a fixed `id`: `registration_open`, `updated_at`. The API may change it, but neither add nor delete rows.

**Where it lives:** migrations `0002`–`0008` in `server/src/db/migrations/` (users and sessions; events and seats; reservations, tickets and payments with the INV-1…4 and INV-7 guards; audit log; user names; check-in; settings). No triggers or stored functions are used; the guards are constraints, indexes and role privileges. One rule stays in application code: a reservation is inserted together with at least one ticket (breaking it would block no seat). `server/test/integration/schema.test.js` proves each guard directly in SQL.

**audit_log** — append-only (**INV-5**):
`id bigserial`, `occurred_at timestamptz default now()`, `actor_type` (`USER|SYSTEM`), `actor_id` (null for system), `action`, `target_type`, `target_id`, `event_id`, `reservation_id` (both nullable correlation columns), `outcome` (`SUCCESS|REJECTED|FAILED`), `reason`, `request_id`, `details jsonb`.
- **No foreign keys:** the log must outlive, and never constrain, the rows it describes. `actor_type = 'SYSTEM'` requires a null `actor_id`; `'USER'` requires one. `target_id` is a `uuid`.
- Indexes: `(target_type, target_id, id)`, `(reservation_id, id)`, `(event_id, id)`, `(actor_id, id)`, `(occurred_at)`.
- Immutability, enforced two ways: no code path updates/deletes; the runtime DB role has `INSERT, SELECT` only on this table.

### 3.3 Database roles
- `app_owner`: runs migrations (owns objects).
- `app_runtime`: used by the API; DML on normal tables, `INSERT, SELECT` only on `audit_log`, no DDL.
The owner role and superusers can still alter audit rows; this is a documented limit of the AUD package, not something we claim to prevent.

### 3.4 Time source
Guarded queries take `:now` from an injectable `Clock` (default: system time). Tests inject a fake clock or a few-second `HOLD_TTL` instead of sleeping. Limitation: with several API instances, clock skew shifts expiry slightly; the single-instance demo is unaffected. Alternative considered: `now()` in SQL (skew-free but harder to test).

## 4. Business logic

### 4.1 State machines
`server/src/domain/` holds one transition table per entity (reservation, ticket, event) exactly as in requirements §6, plus pure guard functions. Services call `assertTransition(entity, from, action, actor)`; an illegal or unauthorized transition throws `INVALID_TRANSITION` / `FORBIDDEN` and is audited as `REJECTED`. One module, no scattered `if`s.

### 4.2 Layout validation and materialization
The Zod schema in `shared/src/layout.js` validates a layout (unique labels, counts, total ≤ `MAX_CAPACITY`); the client uses the same one. `domain/layout.js` has `materialize(layout) → seat rows`, used when publishing, and `compareSeats(before, after)`, used when editing.

After publishing, names and row positions may still change and seats may be added. Removing a held or sold seat answers `409 SEAT_IN_USE` with the seats (INV-7). Removing a free seat or changing the price of an existing one answers `400`: FR-E2 allows only additions, and a price must not change under someone who is choosing.

### 4.3 Use cases and their transactions

**Hold** (`POST /events/:id/reservations`) — one transaction:
1. Lock the user row (`SELECT … FOR NO KEY UPDATE`) so concurrent holds cannot exceed `MAX_ACTIVE_HOLDS`.
2. Idempotency: if `(user_id, Idempotency-Key)` already exists, return that reservation. This comes after the lock, so a repeated request waits for the first one and then finds it. Then count active holds, and lock the event row (`FOR SHARE`) and check it is `PUBLISHED`.
3. **Lazy expiry:** expire any `HELD` reservation past `expires_at` that covers the requested seats (set the reservation to `EXPIRED`, which carries to its tickets; audit as `SYSTEM`). Without this, an unswept dead hold would still block seats.
4. Select seats:
   - A request may combine chosen seats with places in a section; everything is held together or not at all.
   - *Specific seats:* `SELECT … FROM seats WHERE id = ANY($ids) ORDER BY id FOR UPDATE` (a **consistent lock order** prevents deadlocks between overlapping multi-seat requests).
   - *Best available:* candidate free seats in the section ordered by row/number, `FOR UPDATE SKIP LOCKED`; if fewer than *n* are found, that attempt is rolled back to a savepoint and repeated once with blocking locks in id order, before answering `INSUFFICIENT_CAPACITY`, so in-flight losers do not cause false rejections.
   - Whether a seat is free is always read again *after* its lock is held.
   - A deadlock that still happens (`40P01`) is retried a few times (`services/retryDeadlocks.js`).
5. Insert the `reservations` row and one `tickets` row per seat with status `HELD`. If the partial unique index is violated anyway (a path we failed to lock), the transaction aborts and the API returns `409 SEAT_UNAVAILABLE`: **the database is the last line of defence**, the locks are an optimization for fairness and fewer aborts.
6. Insert the audit entry. Commit. All-or-nothing by construction.

**Confirm** (`POST /reservations/:id/confirm`) — three steps, no network call while holding row locks:
1. *Tx A:* `SELECT … FOR UPDATE` the reservation; check owner, `HELD`, `expires_at > :now`; insert a `payments` row `PENDING` with an idempotency key (a repeated request finds the same `PENDING` row and so repeats the same payment, not a new one). Commit. A total of 0 skips the payment.
2. Call the payment provider (timeout, bounded retries on network errors only, same idempotency key).
3. *Tx B:* `UPDATE reservations SET status='CONFIRMED' WHERE id=$1 AND status='HELD' AND expires_at > :now RETURNING …`. One row → its tickets become `VALID` through the cascade; mark payment `SUCCEEDED`, audit. Zero rows → the hold expired or was cancelled while paying: the payment is stored as `SUCCEEDED` and then **refunded automatically**, audit `REJECTED/HOLD_EXPIRED`, return `409`.
Confirm-vs-expire is decided by the `WHERE status='HELD'` guard on a single row: PostgreSQL's row lock makes exactly one of the two updates win (INV-3). Whether to add an explicit `PAYMENT_PENDING` state is deferred (D2).

**Refunds** (`services/settlePayments.js`): every payment of an `EXPIRED` or `CANCELLED` reservation has to be given back. The request that caused it tries at once; whatever is left (provider down, process stopped, event cancelled, a payment left `PENDING` for over a minute) is done by the sweeper. For a `PENDING` payment it first asks the provider with `findPayment` whether money was taken.

**Expire** (sweeper and lazy path): `UPDATE reservations SET status='EXPIRED' WHERE id = ANY(batch) AND status='HELD' AND expires_at <= :now`, which also moves the affected tickets `HELD → EXPIRED` (freeing the seats), then audit entries with `actor_type = SYSTEM`. The sweeper selects batches with `FOR UPDATE SKIP LOCKED LIMIT 100`, so several instances never collide.

**Cancel:** lock reservation; assert transition and permission; set the reservation to `CANCELLED`, which cancels its tickets and frees the seats; if confirmed, request a refund through the provider after commit (recorded in `payments`); audit. Repeating the request returns the existing outcome.

**Event cancel:** one transaction first updates the event row, which waits for holds in progress, then cancels every active reservation of the event, and their tickets with them. The sweeper sends the refunds.

### 4.4 Audit service
`audit.record(tx, entry)` takes the **caller's transaction**, so the audit row commits or rolls back with the change (FR-U1). `audit.guard(ctx, attempt, work)` runs `work` in a transaction; if a business rule refuses it, the attempt is written separately after the rollback, so the evidence survives (FR-U3). A request stopped earlier, by validation or the role check of a route, is not audited. History endpoints read `audit_log` only: ticket history = entries targeting the ticket plus entries sharing its `reservation_id`, ordered by `id` (not `occurred_at`; see ADR 0002). They live in `services/auditTrail.js`, which only reads; who may read is checked against the live reservation and event. Only admins see the names of people who are neither the owner nor the reader.

## 5. API design

Base path `/api/v1`, JSON only, session cookie auth. Collections return `{ data, page, pageSize, total }`; errors use one envelope:

```json
{ "error": { "code": "SEAT_UNAVAILABLE", "message": "…", "details": [ { "field": "seatIds", "issue": "…" } ], "requestId": "…" } }
```

| Method & path | Who | Purpose |
| :-- | :-- | :-- |
| `POST /auth/register` · `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` | public | accounts and session (FR-A*); sign-up also logs in; `403 REGISTRATION_CLOSED` while an admin keeps sign-up closed; `/auth/me` answers `{ user, registrationOpen }`, with `user: null` for guests |
| `GET /events` | public | published events that have not started; `q, venue, from, to` (exclusive)`, availableOnly, sort` (`startsAt`, `price`, `availability`)`, order, page, pageSize` (FR-B1) |
| `GET /events/:id` | public | detail + layout + per-section availability (FR-B2); closed and cancelled events stay readable by link, drafts are 404 except for their organizer and admins |
| `GET /events/:id/seats` | public | seat states `FREE / HELD / TAKEN` for the map (no user identities) and counts per section; standing places are only counted |
| `GET /organizer/events` | organizer (own), admin (all) | events in every status; `q, status, sort` (`createdAt`, `startsAt`, `title`)`, order, page, pageSize` |
| `GET /layout-templates` | organizer, admin | predefined layouts (FR-L3) and `maxCapacity` |
| `POST /events` · `PATCH /events/:id` · `DELETE /events/:id` | organizer (own), admin | create / edit (FR-E1, E2); only a draft can be deleted |
| `POST /events/:id/publish` · `POST /events/:id/cancel` | organizer (own), admin | transitions (FR-E3, E4) |
| `GET /events/:id/sales` · `GET /events/:id/reservations` | organizer (own), admin | seats and revenue per section and in total; reservations with buyer and seats, filter by status and buyer, sorted, paginated, without ticket codes (FR-M2, M3). Other organizers get 403, or 404 for a draft |
| `POST /events/:id/check-ins` | organizer (own), admin | body `{ code }`; `201` with holder and seat; `409 TICKET_USED` or `TICKET_CANCELLED` with the ticket in `details`; `404 TICKET_UNKNOWN` (FR-C1) |
| `POST /events/:id/reservations` | attendee+ | hold; header `Idempotency-Key`; body `{ seatIds: [], places: [{ sectionId, quantity }] }`, either or both; `201`, or `200` when the key was used before |
| `GET /reservations` · `GET /reservations/:id` | owner | own reservations (`status, sort` (`createdAt`, `startsAt`)`, order, page, pageSize`); a hold past its time is shown as `EXPIRED` even before it is stored |
| `GET /reservations/:id/tickets.pdf` | owner | the tickets as a PDF with QR codes, three to an A4 page (FR-T3); `timeZone` for the start time (default `Europe/Bucharest`); `409` unless `CONFIRMED` |
| `POST /reservations/:id/confirm` · `POST /reservations/:id/cancel` | owner (cancel also organizer/admin) | transitions; confirm takes `{ cardToken }` if `GET /reservations/:id` answered a `cardForm` |
| `GET /reservations/:id/history` | owner, organizer (own event), admin | audit timeline (FR-U5) |
| `GET /tickets` · `GET /tickets/:id` | owner | own issued tickets, `VALID` or `CANCELLED` (FR-T1); list: `q` (event name)`, status, sort` (`startsAt`)`, order, page, pageSize`, without codes; the code is only on a single ticket, while it is `VALID` |
| `GET /tickets/:id/history` | owner, organizer (own event), admin | audit timeline of one ticket (FR-U5) |
| `GET /admin/users` · `PATCH /admin/users/:id` | admin | list, role, deactivate (FR-M1) |
| `PATCH /admin/settings` | admin | body `{ registrationOpen }`: close or open sign-up (FR-M4) |
| `GET /admin/audit-log` | admin | filter by actor, target, action, outcome, time; paginated, newest first (FR-U6) |
| `GET /health` | public | liveness + DB check |

Status codes: `400` validation, `401` unauthenticated, `403` forbidden role, `404` missing **or not yours** (no existence leak; a published event is public, so changing someone else's is `403`), `409` conflict/invalid transition/capacity, `422` semantic errors, `429` rate limited.

Stable error codes (initial set): `VALIDATION_ERROR`, `UNAUTHENTICATED`, `INVALID_CREDENTIALS`, `FORBIDDEN`, `REGISTRATION_CLOSED`, `NOT_FOUND`, `EMAIL_TAKEN`, `INSUFFICIENT_CAPACITY`, `SEAT_UNAVAILABLE`, `SEAT_IN_USE`, `HOLD_EXPIRED`, `HOLD_LIMIT_REACHED`, `INVALID_TRANSITION`, `CANCELLATION_CLOSED`, `PAYMENT_FAILED`, `RATE_LIMITED`.

## 6. Security design

- **Passwords:** argon2id, 10 to 128 characters; never logged or returned.
- **Sessions (D3):** random 256-bit token in an `httpOnly`, `SameSite=Lax`, `Secure` (production) cookie; the database stores only its HMAC-SHA-256 keyed with `SESSION_SECRET`, with expiry and revocation. Logout and deactivation revoke sessions. The user's role is read on every request, so changes apply at once. A login locks the user row `FOR SHARE`, so one that races a deactivation cannot leave a live session.
- **Closed sign-up (FR-M4):** checked before the password is hashed, so robots cost little, and again in the transaction that adds the account. That check locks the settings row `FOR SHARE`, so closing waits for sign-ups in progress and none appears after it. The command line (`npm run db:seed`) may still add accounts.
- **CSRF:** `SameSite=Lax`, plus rejection of state-changing requests whose `Origin` does not match the request's own `Host`. Only JSON bodies are parsed.
- **CORS:** off. The SPA is always same-origin: Express serves it in production, and the Vite proxy forwards `/api` in development. No other origin may read responses.
- **AuthZ layers:** `authenticate` → `requireRole(...)` → object-level checks in the service (owner / organizer-of-event). Every service function receives the actor; there is no “trusted” internal path from a route.
- **Validation:** **Zod** schemas on every body, query and param (a `validate(schema)` middleware returns the standard `VALIDATION_ERROR` envelope with field-level details); Sequelize with parameterized queries only; raw SQL uses bind parameters.
- **Admins:** cannot change themselves. A change locks the rows of all active admins, so two admins demoting each other cannot leave the platform without one. The first admin is granted with `npm run admin:grant`.
- **Rate limiting:** failed logins per IP and email (10 in 15 minutes) and per IP (five times that); sign-ups per IP; hold requests per user. Counters are in memory, so they reset on restart and are per instance. Behind a reverse proxy, Express `trust proxy` must be set, or all users share one address.
- **Errors and logs:** a central error handler maps domain errors to the envelope; unknown errors return a generic `500` with `requestId` and no stack trace. Structured logs carry `requestId`, user id and route, never passwords, tokens, cookies or payment data.
- **Secrets:** environment variables only; `.env.example` has placeholders; Stripe keys are test keys and optional.
- **Headers:** `helmet` defaults.

## 7. Payment provider

```js
// payments/index.js (contract)
cardForm → { publishableKey }, or nothing if no card is needed
createPayment({ amountCents, reservationId, idempotencyKey, cardToken })
  → { status: 'SUCCEEDED' | 'FAILED', providerRef, reason }
findPayment({ amountCents, reservationId, idempotencyKey }) → the same, or null if it never arrived
refund({ providerRef, idempotencyKey }) → { status: 'REFUNDED' | 'FAILED' }
```

- **Mock** (`PAYMENT_PROVIDER=mock`, default): deterministic and scriptable by test (success, decline, provider unreachable, no answer after the charge). Used by all tests and load tests.
- **Stripe** (`PAYMENT_PROVIDER=stripe`): test keys only; the server does not start with live ones.
  1. `GET /reservations/:id` also answers `cardForm`. The page shows Stripe's Payment Element, which sends the card to Stripe and returns a **confirmation token**. Our API gets only this token, and stores it nowhere.
  2. The server opens a PaymentIntent under our idempotency key and confirms it with the token. Repeating the first call finds the same PaymentIntent, and Stripe charges one only once, so a lost answer is never paid twice, also with a new token.
  3. If the card is refused, the server cancels the PaymentIntent before it reports `FAILED`. Otherwise a second request still under way could pay it, next to the buyer's new attempt.
  4. Cards that need 3D Secure are refused (`error_on_requires_action`), so the answer is always final, without webhooks and without a state for "waiting" (D2).
  - Payments made with the mock before the switch are marked as refunded without asking Stripe. Switching back while Stripe payments are open would do the same to them; refund these in the dashboard of Stripe.
  - The Content-Security-Policy allows `js.stripe.com`, `hooks.stripe.com` and `api.stripe.com` only with this provider.
- The service layer depends only on the interface. Calls have a time limit of 5 s and up to 3 attempts with the same idempotency key; a failed payment leaves the reservation `HELD` and is audited.

## 8. Frontend design

**Pages / routes:** `/` event list (filters, sort, pagination) · `/events/:id` detail + seat map + picked seats · `/reservations` own reservations, unfinished checkouts too · `/reservations/:id` countdown, pay, cancel, tickets · `/reservations/:id/history`, `/tickets/:id/history` timeline from the audit log · `/tickets` own tickets by event (filters, sort, pagination) · `/tickets/:id` one ticket with its QR code · `/login`, `/register` · organizer: `/organizer/events`, `/organizer/events/new` (template picker + JSON/layout editor + live preview), `/organizer/events/:id` (edit, publish, cancel), `/organizer/events/:id/sales` (seats, revenue, reservations with history and cancel), `/organizer/events/:id/check-in` (scan tickets) · admin: `/admin/users` (search, filters, roles, deactivate), `/admin/audit`.

**Structure:** feature folders; a thin `api/` client (fetch wrapper that attaches `Idempotency-Key`, parses the error envelope and gives up after 20 seconds, longer than the server waits for a payment); an `AuthProvider`; React Router with role-guarded routes (UX only; the server enforces). Server state starts with plain `fetch` through the `api/` client and a small `useApi`-style hook that returns `{ data, loading, error, refetch }`. **TanStack Query is deferred, not rejected:** if caching, background refetching or mutation handling gets repetitive, we may switch; keeping all server calls behind `api/` and these hooks keeps that switch cheap.

**UI stack** (rules for colours, type and components: [`DESIGN.md`](../DESIGN.md))**:** **Tailwind CSS** (via its Vite plugin) with **shadcn/ui** components in plain-JavaScript mode (built on Radix primitives, so dialogs, menus, tabs and form controls are keyboard and screen-reader accessible) and **`lucide-react`** icons. shadcn components are copied into `client/src/components/ui/` and owned by us, so they can be restyled freely. Light/dark theme comes from CSS variables; design tokens (colors for seat states `free / held / taken / selected`, one font, spacing scale) live in one place. Mobile-first utility classes cover the responsive requirement. Mantine was the considered alternative (faster, less distinctive look).

**SeatMap:** renders SVG from the stored layout (sections → rows → seats, row `offset`, standing zones as a block, picked with a counter next to the map); seat state from `GET /events/:id/seats`. Positions come from `seatmap/geometry.js`, pure functions with their own tests. The map is one tab stop: arrow keys move, Space or Enter picks. On a phone it scrolls inside its box so seats stay large enough to tap. Seat states are read again whenever a hold is refused; seats that somebody else took are no longer picked and the message says so.

**Money:** integers in minor units everywhere; the currency (RON) is one constant in `client/src/lib/format.js`.

**Picked seats** (`client/src/picking/`): kept on the event page only, and forgotten when the user leaves it. Logging in on the way to checkout is the exception: the picks travel with the redirect. They reserve nothing. **Checkout** sends the hold request, then opens `/reservations/:id`. A checkout request keeps its `Idempotency-Key` until an answer arrives, so trying again after a lost answer does not hold twice. There is no cart: a reservation belongs to one event (INV-2), so a cart could not be paid for in one go anyway.

**Countdown:** starts from `secondsLeft` in the server's answer, not from the clock of the device, and never decides expiry itself. At zero it reads the reservation again and shows the real state.

Every data view implements loading, empty and error states (general spec §3.5).

## 9. Configuration

| Variable | Default | Meaning |
| :-- | :-- | :-- |
| `DATABASE_URL` | local compose DB | PostgreSQL connection |
| `SESSION_SECRET` | — | key for hashing session tokens; changing it logs everyone out |
| `SESSION_TTL_HOURS` | `168` | session lifetime |
| `LOGIN_MAX_FAILURES` / `LOGIN_WINDOW_SECONDS` | `10` / `900` | login rate limit |
| `HOLD_TTL_SECONDS` | `300` | hold lifetime (tests: a few seconds) |
| `MAX_SEATS_PER_RESERVATION` | `20` | per reservation |
| `MAX_ACTIVE_HOLDS` | `2` | per user |
| `MAX_HOLD_REQUESTS_PER_MINUTE` | `30` | per user, rate limit |
| `CANCEL_CUTOFF_HOURS` | `24` | cancellation window |
| `MAX_CAPACITY` | `5000` | seats per event |
| `SWEEP_INTERVAL_SECONDS` | `10` | expiry sweeper period |
| `PAYMENT_PROVIDER` | `mock` | `mock` or `stripe` |
| `STRIPE_PUBLISHABLE_KEY` / `STRIPE_SECRET_KEY` | unset | test keys, needed with `stripe`; live keys are refused |

Config is parsed and validated once at startup; the app refuses to start on invalid values.

## 10. Testing architecture (detail in `docs/testing.md`)

- Runner: Vitest (native ESM) with `supertest` against `createApp()`; coverage via V8 provider (statements and branches).
- Real PostgreSQL for integration and concurrency tests (separate database, migrated and emptied once per run); no mocked database.
- Folders: `unit/` (state machines, layout, validators), `integration/` (API + DB, negative authN/authZ tests), `concurrency/` (CON scenarios), plus audit tests; one Playwright E2E for workflow W1.
- Fake `Clock` and short TTL for expiry tests; mock payment provider for deterministic payment outcomes.
- Load tests: `npm run load` (`load/`, plain Node) on its own seeded database with the mock provider; results in [capacity.md](capacity.md).

## 11. Build, run, deploy

- Dev: `docker compose up -d` (PostgreSQL) → `npm ci` → migrate → seed → run server and Vite dev server (proxy `/api` to the server).
- Production-mode: `vite build`, Express serves `client/dist`, `NODE_ENV=production`, same-origin cookies with `Secure`.
- On a server: two containers behind a web server that adds HTTPS, see [deployment.md](deployment.md).
- Migrations: Sequelize migrations (plain SQL where needed for partial indexes, generated columns and role grants). Migrations and seed data are excluded from coverage with justification.
- Code documentation: **JSDoc** comments on services, domain functions, middleware and shared schemas (parameters, return values, thrown error codes, invariants touched). No TypeScript, so TypeDoc/TSDoc are not used; if an API reference is wanted, generate it from JSDoc with the `jsdoc` CLI as a dev tool. The HTTP API itself is documented in the endpoint table (section 5), and can later be exported from the Zod schemas as OpenAPI if time allows.
- Seed: `npm run db:seed` adds 45 accounts, 50 events and 200 reservations, through the services and with a clock that runs through the last 40 days ([testing.md](testing.md) §11). The load test has its own data (`load/seed.js`).
- Live demonstration: `npm run demo`, on a database of its own ([demo.md](demo.md)).
- `npm run audit:check` compares the audit log with the stored data. It only reads, in one snapshot, so it can run while the application is in use.

## 12. Risks and open points

| Risk / question | Plan |
| :-- | :-- |
| Best-available allocation under `SKIP LOCKED` could give false `INSUFFICIENT_CAPACITY` | blocking retry before rejecting; tested by CON-1, CON-1b and CON-1c ([ADR 0001](adr/0001-con-seat-allocation.md)) |
| Lock contention on hot seats lowers throughput | measured: no waiting worth mentioning ([capacity.md](capacity.md)) |
| Reservation/ticket status drift (tickets mirror the reservation) | cascading foreign key and generated column + invariant queries in tests |
| A `HELD` ticket leaking to users as if it were a real ticket | list and detail only return `VALID`/`CANCELLED` tickets of reservations that were confirmed; `code` only serialized when `VALID`; negative tests in `integration/tickets.test.js` |
| Payment succeeds after hold expires | automatic refund and audit (tested with the mock; the refund itself also with Stripe) |
| Clock skew with multiple instances | documented limitation; DB `now()` is the alternative |
| Extra libraries (Zod, argon2, helmet, PDFKit with fontkit, uqr for QR codes (jsQR reads them, loaded only on the check-in page), the Archivo and DejaVu font packages, Tailwind CSS, shadcn/ui, lucide-react; React Router and Sequelize are required/standard) | each is justified above; list them in the README. TanStack Query is deferred and may be added later |

## 13. Decision records

- **CON:** locking strategy for holds: [ADR 0001](adr/0001-con-seat-allocation.md)
- **AUD:** transactional audit, immutability, reconstruction: [ADR 0002](adr/0002-aud-audit-trail.md)

The course asks for one per package. The other decisions are explained where they matter: PostgreSQL instead of SQLite (D5) in ADR 0001, seat rows from a JSON layout (D1) in §3, lazy expiry with a sweeper (D4) in §4, server-side sessions (D3) in §6, the payment provider (D2) in §7.
