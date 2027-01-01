# Test Plan — Event Ticketing and Reservations

> Course: Web Technologies 2026–2027 · Team: F1Webbers
> Milestone: **M1 — Analysis/design** · Status: **Draft v0.1 — for team review**
> Inputs: [`requirements.md`](requirements.md) (FR-*, INV-*, W*.*), [`architecture.md`](architecture.md) (design, §10 testing architecture), general spec §4 and packages CON + AUD

Commands and file names below are the **planned** layout; they become real when the skeleton is created.

---

## 1. Goals

1. Prove every **business invariant** (INV-1…INV-7) at the database boundary, not only through the UI.
2. Cover every **workflow acceptance row** (W1.1 … W4.3) with an automated test.
3. Provide **reproducible evidence** for both packages: CON (concurrency) and AUD (audit and reconstruction).
4. Meet the coverage targets (**≥ 70 % statements, ≥ 60 % branches**, backend application code) and honestly list what stays untested.
5. Keep tests deterministic: no wall-clock sleeps, fixed seed data, injected clock, mock payment provider.

Out of scope for automated tests: visual polish, real Stripe calls, real email, cross-browser matrix (manual smoke only).

## 2. Test pyramid and tooling

| Layer | Folder | Tool | Needs DB | What it proves |
| :-- | :-- | :-- | :-- | :-- |
| Unit | `server/test/unit/` | Vitest | no | state machines, layout validation/materialization, Zod schemas, config parsing, price math, error mapping |
| Integration | `server/test/integration/` | Vitest + supertest on `createApp()` | **real PostgreSQL** | endpoints + persistence + auth/authz + validation + audit rows |
| Concurrency (CON) | `server/test/concurrency/` | Vitest, parallel requests | real PostgreSQL | no over-allocation under races |
| Audit (AUD) | `server/test/audit/` | Vitest + supertest + raw SQL | real PostgreSQL | atomicity, immutability, reconstruction |
| Frontend units | `client/test/` | Vitest | no | rules without a page: seat map geometry, picking seats, layout edits, texts of the audit log. No components (§10.3) |
| End-to-end | `e2e/` | Playwright | full stack | workflow W1 in a browser, plus a two-user seat contention smoke |
| Load | `load/` | plain Node script | full stack | capacity (see §9, `docs/capacity.md`) |

Planned scripts (root `package.json`): `test`, `test:unit`, `test:integration`, `test:concurrency`, `test:audit`, `test:e2e`, `test:coverage`, `load`.

### 2.1 Test database
- A dedicated PostgreSQL database (`tickets_test`) from the same `docker-compose` service as development; never the dev database.
- **Template database:** a global setup migrates once (as `app_owner`) into `tickets_test_template`; each test file (or worker) clones it with `CREATE DATABASE … TEMPLATE …`. This gives isolation without per-test truncation.
- **Why not truncate:** the runtime role cannot delete from or truncate `audit_log` (INV-5), and truncating as the owner between tests would not isolate files that share a database. Cloning avoids both problems.
- The API under test connects as **`app_runtime`**, so permission tests are real. Migration/setup helpers use `app_owner`. Raw-SQL assertions use a read-only helper connection.
- Each test creates its own users, event and layout through factories; tests never depend on each other’s rows.

### 2.2 Determinism helpers (`server/test/helpers/`)
- `FakeClock` injected into the app (architecture §3.4): `advance(seconds)`, `set(iso)`. Short `HOLD_TTL` where real time is unavoidable.
- `MockPaymentProvider` scriptable per test: `succeed`, `decline`, `timeout`, `delay(ms)`, `duplicate`, `failRefund`; records all calls.
- Factories: `makeUser(role)`, `makeEvent({ layout })` (published, with materialized seats), `login(user)` (returns an authenticated agent with cookie), small named layouts (`tinyLayout`, `oneSection(n)`).
- `assertInvariants(db)`: runs the invariant queries in §6.1; called in `afterEach` of every integration and CON/AUD test so a violation anywhere fails the suite.
- `reconstructTimeline(db, target)`: rebuilds a history **from `audit_log` rows only** (used by AUD tests).

### 2.3 Naming and traceability
Every test name starts with the id it verifies, e.g. `INV-1: …`, `W1.2b: …`, `FR-A4: …`, `CON-2: …`, `AUD-5: …`, so `spec-check` and reviewers can grep from requirement to test. A requirement without a matching test name is a gap.

## 3. Traceability matrix

### 3.1 Invariants

| ID | Invariant (short) | Primary tests | Layer |
| :-- | :-- | :-- | :-- |
| INV-1 | A seat never has two live (HELD/VALID) tickets | direct SQL double-insert is rejected by the partial unique index; CON-1, CON-2, CON-3 | integration, CON |
| INV-2 | Allocations only reference seats of the reservation’s event; capacity bounded | insert ticket with seat of another event → FK violation; seats ≤ layout total after CON-1 | integration, CON |
| INV-3 | Expiry and confirmation never both succeed; no duplicate tickets | CON-5, CON-6, CON-9; unique `(reservation_id, seat_id)` violation test | CON |
| INV-4 | One ticket per held seat; ticket status mirrors reservation | invariant query after every test; cascade tests (updating a reservation updates its tickets; a ticket status cannot be set on its own) | integration |
| INV-5 | Audit entries immutable and atomic with the change | AUD-2, AUD-4 | AUD |
| INV-6 | Users access only their own reservations/tickets | authorization matrix (§5.4), cross-user tests, `HELD` ticket never listed (`integration/tickets.test.js`) | integration |
| INV-8 | A ticket is used once, and not both used and paid back | CON-13, CON-14; `integration/checkIns.test.js` | CON |
| INV-7 | Seat with a live ticket cannot be removed | `W3.3`; direct `DELETE FROM seats` blocked by `ON DELETE RESTRICT` | integration |

### 3.2 Workflows
Each acceptance row becomes one test with the same id: W1.1, W1.2, W1.2b, W1.3, W1.4, W1.5, W1.6, W1.7 (UI/E2E), W2.1–W2.4, W3.1–W3.5, W4.1–W4.3. Rows that are UI-only (W1.7 loading/error states) are covered by the end-to-end tests (§8).

### 3.3 Functional requirement groups

| Group | Covered by |
| :-- | :-- |
| FR-A* accounts/sessions | `integration/auth.test.js`; hashes verified not plaintext; logout/deactivation revoke sessions |
| FR-E* events, FR-L* layouts | `unit/events.test.js` (state machine, seats from a layout, templates), `shared/test/`, `integration/events.test.js`; drawing (FR-L4) in `client/test/` |
| FR-B* browsing | `integration/event-list.test.js` (filters, sorting, pagination, invalid params) |
| FR-R* reservations | `integration/reservations.test.js`, CON suite |
| FR-T* tickets | own tickets (FR-T1) in `integration/tickets.test.js`; `integration/reservations.test.js`; the PDF (FR-T3) in `integration/ticketsPdf.test.js` and `unit/ticketsPdf.test.js`; that a scanner reads the QR code in `shared/test/qr.test.js` |
| FR-C* check-in | `integration/checkIns.test.js`, CON-13, CON-14; camera repeats in `client/test/newCodes.test.js` |
| FR-M* admin/organizer views | `integration/admin.test.js` (closing sign-up, FR-M4, with sign-ups racing it), `integration/sales.test.js` |
| FR-U* audit | AUD suite |

## 4. Unit tests

| Area | Cases |
| :-- | :-- |
| Reservation state machine | **Full matrix** of (state × action × actor role): every allowed transition passes; every other combination throws `INVALID_TRANSITION` or `FORBIDDEN`; terminal states stay terminal; cutoff rule for `CONFIRMED → CANCELLED` at, before and after the boundary |
| Ticket and event state machines | same matrix; ticket status derived from reservation status |
| Layout | valid example from FR-L1; duplicate section/row labels; zero/negative seat counts; total over `MAX_CAPACITY`; unknown section type; `offset` bounds; `materialize()` yields exactly the expected seat ids and prices; `STANDING` capacity → numbered seats |
| Zod schemas | hold request (`seatIds` and/or `places`, 1…`MAX_SEATS_PER_RESERVATION` in total, no duplicates); pagination/filter/sort query (defaults, bounds, unknown sort field rejected) |
| Config | invalid or missing env values fail startup with a clear message; defaults match requirements §11 (D7) |
| Money/price | sum of seat prices snapshot; integer cents only |
| Error mapping | each domain error → status and stable code; unknown error → generic 500 without stack |
| Clock/time helpers | `expires_at = now + HOLD_TTL`; boundary `now == expires_at` counts as expired |

## 5. Integration and negative tests (real database)

### 5.1 Authentication and sessions
Register (unique email, weak/invalid input), login success/failure (generic error, FR-A4), password stored only as an argon2 hash, cookie flags (`HttpOnly`, `SameSite`), session revoked on logout and on deactivation, expired session rejected, **rate limit** on login returns 429 after N failures.

### 5.2 Events and layouts
Create draft from template and from custom JSON; invalid layout → 400 with field details; publish materializes exactly N seat rows; drafts invisible to attendees; edit after publish may add seats but removing a live seat → `409 SEAT_IN_USE`; publish/cancel transitions; event cancel cancels all holds and tickets in one transaction (W3.4) and frees all seats.

### 5.3 Browsing
`GET /events`: each filter alone and combined; each sort key and order; page boundaries (first, last, beyond last → empty page with correct `total`); `pageSize` cap; invalid parameter → 400 `VALIDATION_ERROR` with `details`. `GET /events/:id/seats` returns seat states without user identities.

### 5.4 Authorization matrix (negative tests)
Each group of endpoints has its own matrix (events, reservations, tickets, the PDF, sales, check-in, histories, `/admin`) that tries the roles which matter there: guest, attendee, organizer-owner, organizer-other, admin. It asserts the expected status (200/201, 401, 403 or 404). There is no single table over all endpoints, so a new endpoint needs its own cases (§10.3). Specific cases:
- Guest cannot hold, confirm, cancel or list tickets (401).
- Attendee cannot create/publish events, list users or read the audit log (403).
- Organizer cannot edit or cancel **another organizer’s** event (W3.5) and cannot read its reservations or history.
- **Cross-user access (INV-6):** user B reading or cancelling user A’s reservation/ticket/history → 404 and an audited `REJECTED` entry (W2.4); never 200.
- A `HELD` ticket is absent from `GET /tickets` and its `code` never appears in any response until `VALID`. Nor is a seat of a checkout that was cancelled before paying, although its status is `CANCELLED` like that of a returned ticket.
- Privilege escalation: attendee cannot set their own `role` via `PATCH`/register body (extra fields ignored or rejected).

### 5.5 Reservations (single-user flows)
W1.1–W1.6, W2.1–W2.4 as listed; plus: hold limits (`MAX_SEATS_PER_RESERVATION`, `MAX_ACTIVE_HOLDS` → `HOLD_LIMIT_REACHED`); hold on an unpublished, closed or cancelled event; `Idempotency-Key` replay returns the same reservation and creates no second hold; repeated confirm and repeated cancel return the existing outcome with no duplicate tickets, payments or audit side effects (FR-R6, W1.5); confirm after expiry, confirm by non-owner, confirm of a cancelled hold → rejected with the right code; cancel after cutoff (W2.3).

### 5.6 Payment integration (mock provider)
Success path; **decline** (reservation stays `HELD`, `PAYMENT_FAILED`, audited); **timeout** (bounded retries, no duplicate charge, state coherent, retry with same idempotency key succeeds once); **duplicate response** from provider handled once; **payment succeeds but hold expired meanwhile** → automatic refund recorded, reservation not confirmed, `HOLD_EXPIRED`, audited; refund failure on cancel is recorded and retriable.

**Stripe:** `unit/stripe.test.js` tests our adapter on a stand-in (`helpers/fakeStripe.js`) with the answers that the real one gave. `npm run test:stripe` runs the same cases on the real Stripe with the test key from `.env`, which shows whether the stand-in still tells the truth. `integration/reservations.test.js` covers the card token: needed, checked, passed on and never stored.

### 5.7 Expiry
Using `FakeClock`: a hold past `expires_at` is rejected on confirm even though the sweeper never ran (FR-R4, lazy check); the **sweeper** expires a batch and frees seats; lazy expiry inside a new hold on the same seat (CON-7); sweeper run twice is idempotent (no duplicate audit entries); expired holds counted out of `MAX_ACTIVE_HOLDS`.

### 5.8 Admin and organizer views
Role change with before/after audit (W4.1), deactivation revokes sessions, user list pagination/search, sales numbers (confirmed / held / available / revenue) match persisted data.

### 5.9 Cross-cutting
Consistent error envelope on every error path (code, message, requestId); unknown route → 404 envelope; malformed JSON → 400; oversized body rejected; CSRF/Origin check (state-changing request with foreign `Origin` → 403); no CORS headers; response and log redaction (no password, token, cookie or card data) — checked by capturing logs during the auth tests.

## 6. Package CON — concurrency suite

**Principles** (see also the `concurrency-test` skill): real PostgreSQL; requests fired truly in parallel with `Promise.all` on separate connections; assert on **persisted state**, not only responses; deterministic seed counts; run each scenario repeatedly (§8) because races are probabilistic.

### 6.1 Invariant queries (`assertInvariants`)
1. No seat has more than one live (`HELD`/`VALID`) ticket.
2. Live tickets per event ≤ seats of that event.
3. Every `CONFIRMED` reservation: exactly one `VALID` ticket per held seat; every `EXPIRED`/`CANCELLED` one: no live ticket.
4. No `HELD` ticket whose reservation is not `HELD`; no `VALID` ticket whose reservation is not `CONFIRMED`.
5. Payments: at most one `SUCCEEDED` payment per reservation; none `SUCCEEDED` for an `EXPIRED` reservation without a matching refund.
6. Audit: every state change has a matching audit entry (counts per action line up).

### 6.2 Scenarios

| ID | Setup | Action | Expected persisted state |
| :-- | :-- | :-- | :-- |
| CON-1 | 1 section, **10 seats**, 25 users | 25 parallel best-available holds of 1 seat | exactly **10** `201`, 15 `409 INSUFFICIENT_CAPACITY`; 10 `HELD` tickets on 10 distinct seats; 0 free seats |
| CON-1b | 1 section, **15 seats**, 20 users | 20 parallel holds of **2** seats | `successes × 2` seats held, `successes = 7`, **1 seat left free** (no false `INSUFFICIENT_CAPACITY`: validates the `SKIP LOCKED` + blocking-retry design); no partial holds |
| CON-1c | 1 section, **90 seats**, 20 users | 20 parallel holds of **20** seats, the maximum | 4 succeed, 16 refused, 10 seats left |
| CON-2 | 1 seat targeted | 25 parallel holds of the **same seat** | exactly one `201`; 24 × `409 SEAT_UNAVAILABLE`; 1 live ticket |
| CON-3 | seats A, B, C | parallel holds `{A,B}`, `{B,C}`, `{C,A}`, many users | all requests **finish** (deadlock timeout 5 s); all-or-nothing; exactly one winner; no leftover partial tickets |
| CON-3b | 1 section, 20 seats, 24 users | chosen seats and best-available places in the same request | all requests finish; no deadlock |
| CON-4 | one user, `MAX_ACTIVE_HOLDS = 2` | 6 parallel holds on different seats | exactly 2 succeed, 4 × `HOLD_LIMIT_REACHED` |
| CON-5 | hold with `expires_at` at the boundary (FakeClock) | confirm and sweeper/expiry fired together, repeated many times | per run exactly one outcome: `CONFIRMED` + `VALID` tickets **or** `EXPIRED` + no live tickets; never both; no duplicate tickets (INV-3) |
| CON-6 | confirmable hold | same confirm sent 10× in parallel | one `CONFIRMED`, one `SUCCEEDED` payment, one set of `VALID` tickets; all responses consistent |
| CON-7 | expired-but-unswept hold on seat S | other user holds S immediately (sweeper disabled) | `201` via lazy expiry; old reservation `EXPIRED`; audit shows `SYSTEM` expiry before the new hold |
| CON-8 | two sweeper instances + live traffic | run both sweepers and confirms concurrently | each expiry happens once; one audit entry per expiry; no deadlock |
| CON-9 | confirmed-or-held reservation | cancel and confirm in parallel | exactly one transition wins; seats consistent; refund issued iff it was confirmed then cancelled |
| CON-10 | event with holds | event cancel in parallel with new holds | no live ticket remains for the cancelled event |
| CON-11 | **1 seat left**, 25 users | parallel holds | exactly one winner; others `409`; last-seat case for the demo |
| CON-12 | one user, one `Idempotency-Key` | the same hold sent 10× in parallel | one reservation; every response returns it; no `SEAT_UNAVAILABLE` |
| CON-13 | one valid ticket | 10 scanners check it in parallel | one lets it in, nine answer `TICKET_USED` |
| CON-14 | one valid ticket | check-in and cancellation in parallel | either used and kept, or cancelled and refused; never both (INV-8) |

### 6.3 Evidence for the ADR
Each run records: scenario id, parallelism, repetitions, outcome counts, and any anomaly. `npm run load:strategies` compares strategies on CON-1/1b/2/3 and three longer scenarios (ordered row locks vs optimistic unique-violation retry vs `SERIALIZABLE` + retry vs advisory lock) with retry counts and latency; results in the ADR. A **negative control** removes a guard (e.g. drops the partial unique index in a throwaway test DB) and shows the suite catches the resulting double allocation, proving the tests can fail. Done by hand on 2026-12-27 and 28, with five guards removed one at a time: results in [ADR 0001](adr/0001-con-seat-allocation.md).

## 7. Package AUD — audit suite

| ID | What it verifies |
| :-- | :-- |
| AUD-1 | **Coverage:** table-driven over every action in FR-U1 — performing it writes exactly the expected entries (one per change, one per ticket) with correct actor, target, action, time and details |
| AUD-2 | **Atomicity:** (a) force a failure after the state change but before commit → state and audit both roll back; (b) force the audit insert to fail → the state change rolls back; (c) no committed change exists without its audit row |
| AUD-3 | **Rejections:** confirm after expiry, unauthorized cancel, invalid transition, hold on taken seat → `REJECTED` entry with reason and actor, and the entry **survives** the rolled-back operation |
| AUD-4 | **Immutability:** SQL `UPDATE`, `DELETE` and `TRUNCATE` as `app_runtime` fail (privileges); the HTTP API exposes no write route for audit data (PUT/PATCH/DELETE → 404/405); attendees get 403 on audit endpoints (W4.3) |
| AUD-5 | **Reconstruction:** drive the lifecycle *hold → confirm → cancel* and, separately, *hold → expire*; `reconstructTimeline()` rebuilds the history using **only** `audit_log`; compare with the expected ordered events, actors (including `SYSTEM` for expiry) and timestamps (W4.2) |
| AUD-6 | **History access:** owner, event organizer and admin can read reservation/ticket history; other users and other organizers get 404 |
| AUD-7 | **No sensitive data:** after a full scenario, scan all `details`/`reason` values for passwords, tokens, cookies and card-like strings; none found |
| AUD-8 | **Shape and order:** required columns non-null; ids strictly increasing; `occurred_at` non-decreasing within a request; `request_id` links entries of one request |

All eight are in `server/test/audit/aud.test.js` (`npm run test:audit`). `reconstructTimeline` is in `server/test/helpers/timeline.js`; it also fails when an entry does not continue from the state the entries before it left.

**The audit check** (`npm run audit:check`, [auditCheck.js](../server/src/services/auditCheck.js)) does this for a whole database: it replays the entries of every reservation, event and account, and compares where they end with what is stored. It lists the differences and ends with exit code 1 if there are any.

**Fault tests** ([auditCheck.test.js](../server/test/audit/auditCheck.test.js), also in `npm run test:audit`) prove that the check can fail. They fill a database of their own (`tickets_test_demo`) with the demo data, where the check must find nothing. Then each of these must be found:

| Fault | Cases |
| :-- | :-- |
| Data changed without an entry, for example a cancelled reservation, a changed amount, a ticket made unused again, a new admin | 15 |
| The log changed by the owner of the tables: entries removed or altered | 9 |
| Entries invented by the application itself, which may add but not change | 5 |
| A service that forgets to write an entry, once for each of the 22 actions of FR-U1 | 22 |

Two controls keep them honest: with nothing forgotten nothing is found, and a reservation that was removed together with all its entries is *not* found, which is the documented limit.

Honest limit to document: a database superuser can still alter audit rows, so the log is tamper-resistant against the application, not tamper-proof.

## 8. End-to-end (Playwright)

`npm run test:e2e` runs against the production-mode build, the mock payment provider and a database of its own (`tickets_e2e`), which is made again and seeded every time. It takes about 45 seconds, nine of them for the demo data, and needs Google Chrome, which it starts without a window and with an empty profile. Every test runs at desktop width and at phone width (375 px): [admin.spec.js](../e2e/admin.spec.js), [buyTicket.spec.js](../e2e/buyTicket.spec.js), [organizer.spec.js](../e2e/organizer.spec.js) and [slowNetwork.spec.js](../e2e/slowNetwork.spec.js).

- **E2E-1 (required, workflow W1), built:** attendee logs in → filters the event list → opens an event → picks seats on the seat map → holds → sees the countdown → confirms → sees the issued tickets → finds them again later through the menu, filters them and opens each one. Assertions on visible UI and, afterwards, on the API (reservation `CONFIRMED`, the same seats and ticket codes).
- **E2E-2 (contention smoke), built:** two browser contexts select the same seat; one succeeds, the other sees a clear `SEAT_UNAVAILABLE` message and the seat map refreshes.
- **W1.7 (slow network), built:** (1) a slow event page and a slow login check say that they are loading; an event page that failed can be loaded again. (2) The server keeps the seat but its answer never comes: after 20 seconds the page says so, and trying again opens the same checkout. Then the payment goes through but the connection breaks: trying again shows the tickets. The history has one hold and one payment. The test moves the clock of the page forward instead of waiting.
- **E2E-3 (organizer), built:** organizer creates an event from a template and changes its price; visitors do not see the draft. After publishing they do. A visitor buys a seat, and the sale shows up for the organizer. The ticket code lets one person in and is refused the second time. The history of the reservation lists all of it.
- **E2E-4 (admin), built:** an admin closes sign-up while a visitor is filling in the form. The form is refused and says why, the home and login pages no longer offer an account, and people who have one can still log in. The admin opens it again, and the audit log has both changes.
- Checks at phone width (375 px): seat map usable and no horizontal page scroll, as part of E2E-1.

**Negative control**, done by hand on 2027-01-01: a ticket missing on the page (E2E-1), the map not loaded again after a refusal (E2E-2) and a page wider than a phone (E2E-1, phone only) each made the named test fail. Sixteen runs in a row passed without the changes. For W1.7, five changes each made the right test fail: no time limit, a limit of 10 seconds, nothing shown during the login check, a new idempotency key for every attempt, and a "Try again" that does not load the seats. For E2E-3, a public list with drafts in it and a ticket that works twice each made it fail at the right step. For FR-M4, leaving out the second check or its lock made the race test fail; the first version of that test did not notice, because it sent its requests too late. The first run also found a real mistake: the title of the reservation page was not a heading for screen readers.

## 9. Repetition, flakiness and CI

- Race tests (CON-3, CON-5, CON-8, CON-9) run **N = 20 iterations** locally (environment variable `CON_REPEAT`, default 20) and at least 5 in CI; any failure is a real bug until proven otherwise.
- No arbitrary `sleep`; use `FakeClock`, awaiting promises, or polling with a bounded timeout.
- Fixed random seeds for generated data; tests print their seed on failure.
- Quarantine policy: a flaky test is fixed or deleted within the milestone, never silently retried.
- **CI (optional but planned):** GitHub Actions with a PostgreSQL service — lint, unit, integration, CON, AUD, coverage on every pull request; E2E on `main` or manual trigger.

## 10. Coverage and what is not tested

### 10.1 Results

Measured on 2027-01-01 with Vitest and its V8 coverage provider.

| Code | Statements | Branches | Tests |
| :-- | --: | --: | :-- |
| **Server** (`server/src`) | **98.9 %** (1400 of 1415) | **96.2 %** (665 of 691) | 418 |
| Shared rules (`shared/src`) | 98.8 % (79 of 80) | 85.3 % (29 of 34) | 36 |
| Browser code (`client/src`) | 12.1 % (156 of 1286) | 7.7 % (81 of 1047) | 23 |

- The course asks for the server only: at least 70 % of statements and 60 % of branches. `npm run coverage` measures it, **fails below these numbers** and writes an HTML report to `server/coverage/`.
- The other two have no threshold. To measure them, run `npx vitest run --coverage --coverage.include='src/**/*.{js,jsx}'` in `shared/` or `client/`.
- The browser number counts unit tests only. They cover the rules (seat map geometry, picking seats, layout edits, texts of the audit log) and no components. The end-to-end tests run the pages for buying a ticket and for organizers (§8), but are not counted.
- Coverage says that a line ran, not that a test would notice a mistake in it. For that we remove guards and watch the tests fail (§6.3, §8).

### 10.2 What the server number leaves out

| Left out | Why |
| :-- | :-- |
| `src/db/migrations/**` | Every run with a database applies them, but before the tests and in another process, where the tool cannot see them. `integration/schema.test.js` checks the result: constraints, indexes and rights. |
| `src/db/cli.js` | Reads the command (`up`, `down`, `status`) and calls the migration runner. |
| `src/server.js` | Connects tested parts and starts listening. Every end-to-end run starts it. |
| `src/cli/**` | `seed.js`, `grantAdmin.js` and `auditCheck.js` only call services that have tests. What `seed.js` adds (`demoData.js`) has tests too (`audit/auditCheck.test.js`), and every end-to-end run starts it. |

Of what is counted, 15 statements never ran:

- **1** is the `down` of a migration (`db/migrate.js`).
- **7** are for cases that our own code should prevent or that a race must hit exactly: audit entries outside a transaction (2), two requests that settle the same payment in the same instant (3, or 2 in some runs), a double seat that only the database stops, stopping the server while the sweeper runs. CON-5, 6, 8 and 9 run such races, but did not hit these lines.
- **7** are ordinary: confirming or cancelling a reservation that does not exist, the successful answer of `GET /layout-templates`, publishing a draft after the capacity limit was lowered (2), the real clock, which tests replace, a refund while the provider is unreachable, and other methods than `GET` on a page address.

The branches that never ran are these cases too, and fallback values.

### 10.3 Gaps and their risk

"Tried by hand" means: once, on 2027-01-01, against the production build with its own database. It shows that something works today, but nothing warns us if it breaks tomorrow.

| Not tested | What could go wrong | Risk | What we know, and what would close it |
| :-- | :-- | :-- | :-- |
| **Loading and error messages outside the checkout** | A failed request leaves an empty page or no way to try again. | Low | W1.7 is tested for the event page, the checkout and the payment, the login check included. The other pages use the same code for it (`useApi`, `messageOf`), but no test breaks their requests. Creating an event has no idempotency key: if the answer is lost, trying again can leave a second draft, which can be deleted. |
| **Pages of admins** in a browser: changing accounts, filtering the audit log; for organizers, drawing rows and sections by hand | A page breaks although the API works, for example an admin cannot change a role. | Low to medium | E2E-3 covers the way of an organizer from a draft to the entrance, E2E-4 closing sign-up. The API behind the other pages has tests, the pages have none. Another end-to-end test would close it. |
| **Other browsers** than Chrome | Layout or dialogs differ in Safari and Firefox. Nearly every browser on an iPhone is Safari underneath. | Medium | Not tried. Playwright can run the same tests in both. |
| **The camera at the entrance** | The scanner does not start or does not read a ticket, and there is a queue. | Medium | Tests cover that a decoder reads our QR codes and that one ticket in front of the camera counts once. No test opens a camera. The code can also be typed. Try it on the phone that will be used. |
| **Stripe** | Its rules can change, and the automatic tests use a stand-in for it. Cards that need 3D Secure are refused, and there are no webhooks. | Low with test keys, high with real money | `npm run test:stripe` runs the same 8 cases on the real Stripe in test mode, in about 5 seconds: all passed on 2027-01-01. Tried by hand in a browser the same day: a declined card, a 3D Secure card, a payment with Enter, a refund, the phone width, both themes, and Stripe unreachable. The server refuses live keys (tested). |
| **Database outage** | The server stops, or does not recover. | Low | Tried by hand: with the database gone for 15 seconds, requests answered `500` and the health check `503`. The next request after it came back worked, without a restart. Only the health check has a test. |
| **Several servers at once** | Clocks that differ move the end of a checkout. Login and checkout limits are counted per process, so each server would allow the full number. | Low: we run one | Seats stay safe, because the database guards them (INV-1). Needs shared counters and the clock of the database before a second server starts. |
| **Undoing a migration** | `down` fails when we need it. | Low | Tried by hand on an empty database: all seven undone and applied again, with the same number of columns, indexes, constraints and rights. Undoing them deletes data, so on the server a copy of the database is the way back. |
| **The deployment** | The script or the container fails, and the site is down. | Low | `deploy/deploy.sh` waits until the app reports healthy, which is its only check. Open the site after each run. |
| **A new endpoint without an access check** | Somebody reads or changes what is not theirs. | Low today | Every endpoint that needs a login is tested without one. Nothing forces the next one to be: that is up to review. |

**Found and fixed while writing this table:** the page had no time limit, so a server that never answered left the button spinning forever, and pages that need a login stayed empty during the login check. Both were part of W1.7, and both have a test now.

**No continuous integration:** all of this runs only when one of us starts it. The plan for it is in §9.

## 11. Test data and demo scenario

- **Demo data:** `npm run db:seed` ([demoData.js](../server/src/cli/demoData.js)) adds 45 accounts, 50 events and 200 reservations in every state: paid, returned, cancelled by the organizer or with the whole event, run out, declined and then paid, and still open. Eight events are over and have check-ins, one is sold out. Everything goes through the services with a clock that is moved through the last 40 days, so the audit log tells the same story. The choices come from a fixed seed; the dates count from today. Running it twice adds nothing.
- **Load data:** about 1,000 events and 50,000 reservations, for the performance tests only (`load/seed.js`).
- **Live demo** (also an acceptance test): `npm run demo` starts from the demo data and shows, each with a check, (1) 25 people after 10 seats, with the `201`/`409` counts and the invariants; (2) the seats coming back after a short `HOLD_TTL_SECONDS`; (3) the history of a ticket, rebuilt from the log; (4) changes to the log being refused; (5) the audit check, before and after a change behind its back. [demo.md](demo.md) has the steps for the presentation, the browser part included. Tried on 2027-01-01 with the entries for cancelled tickets left out of the code: it reported four failed checks and ended with exit code 1.

## 12. Performance tests (summary; detail in `docs/capacity.md`)

**Done**, see [capacity.md](capacity.md). `npm run load` with scripts in `load/`, mock payment provider, their own seeded database, workload mix from requirements §9.5 (70 % browse, 15 % detail, 10 % hold, 4 % confirm, 1 % cancel), **three load levels** (e.g. 10 / 50 / 100 virtual users). Record p50/p95, throughput, error rate (expected `409`s separated from unexpected `5xx`), CPU/memory where available, and the test environment (machine, Node and PostgreSQL versions, pool size). Raw RPS is not compared across machines. After each level the invariants (`server/test/helpers/invariants.js`, the same as in the tests) are checked over the whole database. Estimate sustainable capacity against the stated objective and name the likely bottleneck (hot-seat lock contention, pool size, sweeper).

## 13. Entry and exit criteria per milestone

| Milestone | Tests due |
| :-- | :-- |
| **M1** | This plan; skeleton runs one passing unit test and one integration test against the test database; test helpers (`FakeClock`, mock provider, factories, `assertInvariants`) stubbed |
| **M2** | Unit tests for state machines and layout; integration tests for auth, events, reservations, negative authorization matrix; first verifiable scenario **CON-1/CON-2** green and repeatable; AUD-1/AUD-4 started; initial coverage report |
| **M3** | All of §4–§8 green; E2E-1 and E2E-2; coverage thresholds met with gap analysis; load tests at three levels with `docs/capacity.md`; ADR evidence linked from CON and AUD summaries; demo script rehearsed |

## 14. Open points

- Final choice of lint/format setup and whether CI runs on every push or only on pull requests.
- Whether frontend component tests stay "light" or are expanded if coverage of the SeatMap logic is low.
- Whether a throwaway negative-control run (§6.3) is automated or documented as a manual experiment.
