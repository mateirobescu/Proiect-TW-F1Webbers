# Requirements — Event Ticketing and Reservations

> Course: Web Technologies 2026–2027 · Team: F1Webbers
> Written for M1, kept up to date since · Describes the application as of 2027-01-01
> Topic sheet: [`specs/topic-event-ticketing.md`](specs/topic-event-ticketing.md) · Packages: **CON** + **AUD**

Section 11 records the decisions D1–D7.

---

## 1. Purpose and scope

Organizers publish events with limited seating. Attendees browse events, **temporarily hold** seats, then **confirm** (pay) within a time limit, receiving tickets. Unconfirmed holds **expire** and release the seats. Admins oversee the system. Every critical change is recorded in an audit trail from which any ticket's lifecycle can be reconstructed.

**In scope:** events with seat layouts and a seat map, holds with expiration, confirmation, cancellation, tickets, administration, audit trail, payment integration (mock provider + Stripe test mode).
**Out of scope:** real-money payments, email delivery. Public hosting is not required; the application also runs on a small server of ours ([deployment.md](deployment.md)).

## 2. Actors and roles

| Role | Description | Key permissions |
| :-- | :-- | :-- |
| **Guest** | Unauthenticated visitor | Register, log in, browse published events |
| **Attendee** | Registered user (default role) | Hold, confirm, cancel **own** reservations; view **own** tickets |
| **Organizer** | Registered user approved to run events | Everything an attendee can do, plus create/edit/publish/cancel **own** events; view reservations, sales and audit history for **own** events |
| **Admin** | Platform administrator | Manage users and roles, manage any event, view all reservations and the full audit log, force-cancel reservations |
| **System** | Background actor (expiry sweeper) | Expires holds; recorded in the audit trail as actor `system` |

Roles are enforced **server-side** on every endpoint (authentication + role check + object-level ownership check). The UI hides forbidden actions but is never the enforcement point.

## 3. Domain glossary

- **Event** — a scheduled occurrence with a venue, start time and a seat layout.
- **Seat layout** — a JSON document describing an event's seating (sections, rows, seats, optional standing zones); validated server-side and rendered by the SPA as a seat map (section 4.9).
- **Seat** — one allocatable unit of an event, created from the layout when the event is published and identified by section, row and number (e.g. `A-B-7`).
- **Reservation** — a user's request for 1–`MAX_SEATS_PER_RESERVATION` seats of one event; it owns the seats it holds.
- **Hold** — a reservation in state `HELD`; seats are reserved until `expires_at`.
- **Ticket** — one record per seat of a reservation. It is created with the hold (status `HELD`, which blocks the seat but is not shown to the user as a ticket) and becomes `VALID`, the user's proof of purchase, when the reservation is confirmed. It is also the seat-allocation record: there is no separate allocation table.
- **Audit entry** — immutable record of one important action (actor, time, target, action, outcome).

## 4. Functional requirements

### 4.1 Accounts and authentication
- **FR-A1** Users register with first name, last name, email and password; the form asks for the password twice. Email is unique. Passwords are stored only as salted hashes (argon2id or bcrypt).
- **FR-A2** Users log in and receive a session (httpOnly, `SameSite` cookie or equivalent); logout invalidates it.
- **FR-A3** New accounts are `ATTENDEE`. Only an Admin can grant `ORGANIZER` or `ADMIN`.
- **FR-A4** Failed logins return a generic error and are rate-limited.

### 4.2 Events (Organizer / Admin)
- **FR-E1** An organizer creates an event with title, description, venue, start time and a **seat layout** (section 4.9), chosen from a predefined template or supplied as JSON. Total seats must be between 1 and `MAX_CAPACITY`. New events are `DRAFT`.
- **FR-E2** Drafts may be edited freely. After publishing, the layout may only **add** seats; a seat that currently has an active allocation (held or confirmed) can never be removed. Start time/venue changes are audited.
- **FR-E3** An organizer publishes a draft (`DRAFT → PUBLISHED`); publishing materializes one seat row per layout seat. Only published events are visible to attendees and reservable.
- **FR-E4** An organizer/admin cancels an event (`PUBLISHED → CANCELLED`): all active holds are cancelled and all confirmed tickets are cancelled in the same transaction.
- **FR-E5** Events past their start time are `CLOSED` and no longer reservable.

### 4.3 Browsing
- **FR-B1** Attendees list published events with **filtering** (date range, venue/city, free-text title, only-available), **sorting** (date, price, availability) and **pagination** (`page`, `pageSize`, total count). Invalid parameters yield a 400 with field-level errors.
- **FR-B2** Event detail renders the seat map from the layout, showing each seat as free, held or taken, plus per-section availability counts. Availability refreshes on load and after every hold/confirm/cancel action the user performs.

### 4.4 Holds, confirmation, cancellation
- **FR-R1 Hold.** An attendee holds *n* seats of a published event, either by **choosing specific seats** on the seat map or by requesting *n* seats in a section ("best available", auto-assigned), or both in one request. If any chosen seat is unavailable the request fails with `409 SEAT_UNAVAILABLE` (listing the seats); if fewer than *n* seats are available in the section it fails with `409 INSUFFICIENT_CAPACITY`. Either way **nothing** is held (all-or-nothing). Success returns the reservation with `expires_at = now + HOLD_TTL`.
  In the interface, people pick seats on the event page, and the hold begins with **Checkout**. Picking reserves nothing, and there is no cart. "Hold" is the name used in the specification, code and API; users only see "checkout".
- **FR-R2 Hold limits.** An attendee may have at most `MAX_ACTIVE_HOLDS` (default 2) concurrent holds, and at most `MAX_SEATS_PER_RESERVATION` (default 20) seats per reservation.
- **FR-R3 Confirm.** The owner confirms a `HELD` reservation before `expires_at`. Payment is requested through the payment-provider interface (section 7); on success the reservation becomes `CONFIRMED` and its tickets move from `HELD` to `VALID`, atomically.
- **FR-R4 Expiry.** A hold past `expires_at` can never be confirmed, even if the sweeper has not run yet. The sweeper (and lazy checks on read/write) moves it to `EXPIRED` and releases its seats.
- **FR-R5 Cancel.** The owner may cancel a `HELD` reservation (releases seats) or a `CONFIRMED` one up to `CANCEL_CUTOFF` before the event (cancels tickets, releases seats, triggers a simulated refund). Admin/organizer-of-event may force-cancel.
- **FR-R6 Idempotency.** Repeating a confirm or cancel request (same reservation, same client retry) returns the already-reached outcome rather than duplicating tickets, charges or audit side effects. Hold creation accepts an `Idempotency-Key` header.
- **FR-R7** `HOLD_TTL` is configurable by environment variable (default 5 min; tests use a few seconds).

### 4.5 Tickets
- **FR-T1** Attendees list their own tickets (filter by status/event, sort by event date, paginate) and open a ticket detail with a unique ticket code. Only `VALID` and `CANCELLED` tickets are listed; `HELD` tickets are part of an unconfirmed hold and are never shown as tickets or expose their code. The same goes for the seats of a checkout that was cancelled before it was paid: their status is `CANCELLED` too, but nobody ever had a ticket for them.
- **FR-T2** A user can never read another user's reservation or ticket (404 for non-owners, not 403, to avoid existence disclosure).
- **FR-T3** The owner downloads the tickets of a `CONFIRMED` reservation as one PDF, with event, place, name and ticket code on each. The code is also shown as a QR code, there and on the page. Any other status is refused, because those tickets do not admit anybody.

### 4.6 Check-in at the entrance
- **FR-C1** The organizer of an event (or an admin) checks tickets by scanning the QR code with the camera or typing the ticket code. A `VALID` ticket is let in once. A used ticket is refused with the time it was used, a cancelled one as cancelled, and anything else as not a ticket for this event. Every attempt is audited.
- **FR-C2** Once a ticket is used, its reservation can no longer be cancelled by anybody. It is only cancelled together with the whole event.

### 4.7 Administration
- **FR-M1** Admins list/search users by name or email (paginated), change roles, and deactivate accounts.
- **FR-M2** Admins and organizers (own events only) view reservations per event with status filters.
- **FR-M3** Organizers see per-event sales: confirmed seats, held seats, available seats, revenue.
- **FR-M4** An admin can close sign-up for the whole site and open it again. While it is closed, nobody can create an account; people who have one log in and buy as before. Refused sign-ups are not written to the audit log, or robots could fill it.

### 4.8 Audit trail (package AUD)
- **FR-U1** The following actions each produce an audit entry **in the same database transaction** as the change: user registration/role change/deactivation; sign-up closed/opened; event create/publish/update/cancel; hold created; hold expired; reservation confirmed; reservation cancelled; ticket issued; ticket cancelled; ticket used at the entrance; payment requested/succeeded/failed/refunded.
- **FR-U2** Each entry stores: `id` (monotonic), `occurred_at`, `actor_type` + `actor_id` (user or `system`), `action`, `target_type` + `target_id`, `outcome` (`SUCCESS` / `REJECTED` / `FAILED`), `reason` (for rejections, e.g. `INSUFFICIENT_CAPACITY`), `request_id`, and a small JSON `details` payload (before/after status, quantity).
- **FR-U3** Rejected critical attempts (e.g. confirm after expiry, unauthorized cancel) are audited with outcome `REJECTED`.
- **FR-U4** The audit log is **append-only**: no API exists to edit or delete entries, and the application DB role has no `UPDATE`/`DELETE`/`TRUNCATE` privilege on it, so the database refuses such attempts.
- **FR-U5** `GET /tickets/:id/history` and `GET /reservations/:id/history` reconstruct the full ordered lifecycle (hold → confirm/expire/cancel → tickets) from audit entries alone. Owner, event organizer and admin may read it; others may not.
- **FR-U6** Admins can browse/filter/paginate the global audit log (by actor, target, action, time range). Audit entries never contain passwords, tokens or card data.

### 4.9 Seat layout
- **FR-L1** A layout is a versioned JSON document: a list of **sections**, each either `SEATED` (ordered rows with a seat count and an optional horizontal offset, so curved or staggered rows can be drawn) or `STANDING` (an anonymous capacity, materialized as that many auto-assigned seats). Each section has a name and a price (in minor currency units), so pricing is per section.
- **FR-L2** The server validates layouts (schema, unique section/row labels, seat counts > 0, total ≤ `MAX_CAPACITY`) and rejects invalid ones with field-level errors.
- **FR-L3** The platform ships a few **predefined templates** (e.g. small theatre, arena with standing pit) that organizers can start from or edit.
- **FR-L4** The SPA renders the seat map from the same JSON the server stores; there is no second source of truth for geometry.

Example:
```json
{
  "version": 1,
  "sections": [
    { "id": "A", "name": "Orchestra", "type": "SEATED", "price": 5000,
      "rows": [ { "label": "A", "seats": 12 }, { "label": "B", "seats": 14, "offset": -1 } ] },
    { "id": "P", "name": "Pit", "type": "STANDING", "price": 3000, "capacity": 200 }
  ]
}
```

## 5. Workflows with acceptance criteria

### W1 — Attendee holds and confirms seats
1. Attendee logs in, filters events (e.g. "available only, next 30 days, sort by date").
2. Opens an event, picks seats on the map (or a number of places in a section), clicks **Checkout**. This starts the hold.
3. Sees a countdown to `expires_at` and pays.
4. Sees confirmation and the issued tickets.

| # | Given | When | Then |
| :-- | :-- | :-- | :-- |
| W1.1 | Published event with 10 free seats | Attendee holds 3 | 201; availability becomes 7; reservation `HELD`; audit `HOLD_CREATED` |
| W1.2 | Section with 2 free seats | Attendee requests 3 (best available) | 409 `INSUFFICIENT_CAPACITY`; availability unchanged; no reservation row; audit `REJECTED` |
| W1.2b | Seat A-B-7 already held by another user | Attendee holds A-B-6 and A-B-7 | 409 `SEAT_UNAVAILABLE` listing A-B-7; A-B-6 is **not** held; audit `REJECTED` |
| W1.3 | Active hold, before expiry | Owner confirms | 200; reservation `CONFIRMED`; 3 `VALID` tickets; audit entries for payment, confirmation, tickets |
| W1.4 | Hold past `expires_at` | Owner confirms | 409/410 `HOLD_EXPIRED`; no `VALID` tickets (the held ones become `EXPIRED`); seats available again |
| W1.5 | Confirmed reservation | Owner repeats the confirm request | 200 with the same tickets; no duplicates, no second charge |
| W1.6 | Any state | Request has missing/invalid fields | 400 with consistent error body; UI shows field errors |
| W1.7 | Slow network | Request in flight | UI shows loading state and handles error/timeout with retry |

### W2 — Attendee cancels
| # | Given | When | Then |
| :-- | :-- | :-- | :-- |
| W2.1 | `HELD` reservation | Owner cancels | `CANCELLED`; seats released immediately |
| W2.2 | `CONFIRMED`, before cutoff | Owner cancels | Reservation + tickets `CANCELLED`; seats released; refund recorded |
| W2.3 | `CONFIRMED`, after cutoff | Owner cancels | 409 `CANCELLATION_CLOSED`; nothing changes |
| W2.4 | Someone else's reservation | Attendee cancels it | 404; audit `REJECTED` |

### W3 — Organizer runs an event
| # | Given | When | Then |
| :-- | :-- | :-- | :-- |
| W3.1 | Organizer logged in | Creates event | `DRAFT`, owned by organizer, invisible to attendees |
| W3.2 | Valid draft | Publishes | `PUBLISHED`, appears in listing |
| W3.3 | Published event, seat A-A-1 held or confirmed | Organizer edits layout to remove A-A-1 | 409 `SEAT_IN_USE`; layout unchanged |
| W3.4 | Published event with holds and tickets | Cancels event | Event `CANCELLED`; all holds/tickets cancelled atomically; audited |
| W3.5 | Another organizer's event | Organizer edits it | 404/403; audit `REJECTED` |

### W4 — Admin oversight and audit
| # | Given | When | Then |
| :-- | :-- | :-- | :-- |
| W4.1 | Admin | Promotes attendee to organizer | Role changes; audit entry with before/after |
| W4.2 | Ticket with history | Admin opens ticket history | Ordered timeline reconstructs hold → confirm → cancel with actors and times |
| W4.3 | Attendee | Calls audit endpoints | 403; and no endpoint can alter an audit row |

## 6. Multistate business workflows (package STA-style rigor)

Implemented as an **explicit state machine** (transition table + guard functions in one module), not scattered `if`s.

**Reservation**
```
              confirm (before expiry, payment OK)
   HELD ───────────────────────────────────────▶ CONFIRMED ──cancel (before cutoff)──▶ CANCELLED
    │  ╲                                                                                  ▲
    │   ╲── cancel (owner / organizer / admin) ───────────────────────────────────────────┘
    │
    └── expire (now ≥ expires_at; system) ──▶ EXPIRED
```
Terminal states: `EXPIRED`, `CANCELLED`. Anything not drawn is rejected with `409 INVALID_TRANSITION` and audited.

**Ticket:** created `HELD` with the hold, then `HELD → VALID` (confirm), `HELD → EXPIRED` (expiry), `HELD | VALID → CANCELLED` (cancel). A ticket's status always follows its reservation (`HELD`, `CONFIRMED`→`VALID`, `EXPIRED`, `CANCELLED`); tickets are never changed on their own. Being used at the entrance is not a status but a time on the `VALID` ticket (`checked_in_at`), because one reservation may arrive in parts.
**Event:** `DRAFT → PUBLISHED → CLOSED` and `PUBLISHED → CANCELLED` (`DRAFT` may also be deleted if it never had reservations).

| Transition | Allowed actors | Preconditions |
| :-- | :-- | :-- |
| HELD → CONFIRMED | reservation owner | now < `expires_at`; event `PUBLISHED`; payment succeeded |
| HELD → EXPIRED | system | now ≥ `expires_at` |
| HELD → CANCELLED | owner, event organizer, admin | — |
| CONFIRMED → CANCELLED | owner (before cutoff), organizer, admin | event not `CLOSED`; no ticket used yet (FR-C2) |

## 7. External integration (general spec §3.7)

Payments go through a **payment-provider interface** (`createPayment`, `refund`) with an explicit contract (amount, reservation id, idempotency key, and a card token if the provider has a card form → `SUCCEEDED` / `FAILED`) and two adapters:

- **Mock provider (default):** local, deterministic, configurable to delay, fail, time out or return duplicates. Used by all automated tests and load tests, so the project is fully reproducible with no accounts or keys.
- **Stripe test-mode adapter (opt-in):** enabled by environment variables (`PAYMENT_PROVIDER=stripe`, Stripe test keys). Test mode only, never real money: the server refuses to start with live keys. Keys are never committed. The buyer types the card into a form of Stripe, so card numbers never reach our server.

The main app calls the provider with a timeout. A payment failure leaves the reservation `HELD` (until expiry) and is audited. A payment that succeeds after the hold ran out is refunded automatically and audited. Only cards are accepted, and only those that Stripe can charge at once: a card that needs a confirmation by the bank (3D Secure) is refused with an explanation. So no `PAYMENT_PENDING` state and no webhook is needed (see D2).

## 8. Business invariants (enforced at server/database boundary)

| ID | Invariant | Enforcement |
| :-- | :-- | :-- |
| **INV-1** | A seat is never assigned to two live tickets (`HELD` or `VALID`) | Partial unique index on `tickets(seat_id) WHERE status IN ('HELD','VALID')` + transaction |
| **INV-2** | Allocated seats (held + confirmed) never exceed event capacity | Seats are materialized from the layout; allocations reference seats of that event only (composite foreign key), so capacity is bounded by construction |
| **INV-3** | Expiry and confirmation cannot both succeed for one hold, nor create duplicate tickets | Status-guarded updates (`WHERE status='HELD' AND expires_at > :now`) inside one transaction; unique `(reservation_id, seat_id)` on tickets |
| **INV-4** | Every reservation has exactly one ticket per seat it holds, and its status matches the reservation (`CONFIRMED` ⇒ all `VALID`; `EXPIRED`/`CANCELLED` ⇒ none live) | Tickets created in the hold transaction; ticket status tied to the reservation by a cascading foreign key and a generated column; invariant query in tests |
| **INV-5** | Audit entries are immutable and written atomically with the change | Same-transaction insert; no `UPDATE`/`DELETE`/`TRUNCATE` privilege for the application role |
| **INV-6** | Users can only access their own reservations/tickets | Object-level checks in service layer; negative tests |
| **INV-7** | A seat with a live ticket can never be removed from the layout | Foreign key `RESTRICT` from `tickets` to `seats` + guarded update in transaction |
| **INV-8** | A ticket lets in one person at most, and is never both used and paid back by a cancellation of its reservation | Check-in and cancellation lock the same reservation row; guarded update (`WHERE status = 'VALID' AND checked_in_at IS NULL`); check constraints on `tickets` |

## 9. Non-functional requirements

### 9.1 Security (general spec §6)
- Hashed passwords; secrets only via env vars; `.env.example` without secrets.
- Input validation on every endpoint (schema validation), parameterized queries via Sequelize.
- Documented policy for CORS (off: the SPA is same-origin), cookies (httpOnly, SameSite, Secure in prod), CSRF approach, and error handling (no stack traces or internal details to clients; no sensitive data in logs).
- Rate limiting on login and hold endpoints.

### 9.2 API conventions
- JSON REST; consistent error envelope `{ error: { code, message, details[], requestId } }`; stable machine-readable `code` values; correct HTTP statuses (400/401/403/404/409/422/429).
- All collections return `{ data, page, pageSize, total }`.

### 9.3 Frontend
- React + Vite SPA, responsive down to phone width; every data view has loading, empty and error states; hold countdown driven by server `expires_at`, not client clock.

### 9.4 Testing and coverage (general spec §4)
- Unit tests: state machine, guards, validation. Integration tests: API + DB. Negative tests: validation, authN/authZ, cross-user access. One automated E2E workflow (W1).
- **CON tests:** ≥ 20 concurrent hold requests against insufficient capacity (assert exactly *capacity* seats allocated, remainder rejected with 409, persisted state consistent); ≥ 20 concurrent requests for the *same* seat (exactly one wins); overlapping multi-seat requests (no deadlock, all-or-nothing); confirm-vs-expire race; simultaneous holds on the last seats.
- **AUD tests:** full ticket lifecycle reconstruction from audit rows only; attempts to modify/delete audit rows (API and DB level) fail.
- Backend coverage targets: ≥ 70% statements, ≥ 60% branches; exclusions documented.

### 9.5 Performance and capacity (general spec §5)
Assumptions made before the first measurement; the results are in [capacity.md](capacity.md).
- Seed data: 50 events, 200 reservations for the demo; for load tests ~1,000 events and ~50,000 reservations.
- Workload mix: 70% event browsing, 15% event detail, 10% hold, 4% confirm, 1% cancel.
- Three load levels (e.g., 10 / 50 / 100 virtual users) with a script (built in plain Node, see [capacity.md](capacity.md)).
- Objectives at the middle level: browsing p95 < 300 ms; hold/confirm p95 < 800 ms; unexpected 5xx rate < 1% (expected 409s excluded). Report p50/p95, throughput, errors, CPU/memory, environment.
- Expected bottlenecks to measure and document: row-lock contention on popular seats, connection-pool size, and sweeper load.

### 9.6 Reproducibility
- `README.md` with setup, migrate/seed, run, test, coverage, load-test and production build/start steps; `.env.example`; lockfile; synthetic deterministic seed data; `docker-compose.yml` that starts PostgreSQL.

## 10. Optional extension
Locally validated QR codes on tickets. **Built:** tickets carry the QR code (FR-T3) and the organizer checks it with our own page (FR-C1), without any outside service. Not required; only attempted if all mandatory items are done and no paid service is needed. Numbered seats with a seat map, which the topic sheet lists as an optional extension, are pulled into the core scope by decision D1; the extension note still applies, so it must never replace a mandatory requirement.

## 11. Decisions

| ID | Topic | Status | Decision / current default |
| :-- | :-- | :-- | :-- |
| **D1** | Seats | **Decided** | Seat rows materialized from a JSON **seat layout** (predefined templates + custom JSON), rendered as a seat map by the SPA (section 4.9). `STANDING` zones are included. |
| **D2** | External integration | **Decided** | Payment-provider interface with a **mock** adapter (default, used by tests and load tests) and an opt-in **Stripe test-mode** adapter (section 7). No `PAYMENT_PENDING` state: the server confirms the payment itself and refuses cards that need 3D Secure. Real money would need that state and webhooks. |
| **D3** | Sessions | **Decided (for now)** | **Server-side session** stored in the database, referenced by an httpOnly cookie. JWT only if a need appears. |
| **D4** | Hold expiry | **Decided** | **Lazy `expires_at` check inside every guarded write + periodic sweeper** (~10 s), so correctness never depends on the sweeper. |
| **D5** | Database and concurrency | **Decided** (instructor approved) | **PostgreSQL** via Sequelize (row locks, partial unique indexes, `REVOKE UPDATE/DELETE` on the audit table), run with `docker-compose`. Instructor approval obtained, as the spec requires for a database other than SQLite; the CON ADR documents SQLite as the rejected alternative. |
| **D6** | Audit actor for expiry | **Decided** | Dedicated `system` actor, no user id. |
| **D7** | Default parameters | **In use** | `HOLD_TTL`=5 min, `MAX_SEATS_PER_RESERVATION`=20, `MAX_ACTIVE_HOLDS`=2, `CANCEL_CUTOFF`=24 h, `MAX_CAPACITY`=5,000. All environment variables. |

## 12. Traceability to course requirements

| Course requirement | Covered by |
| :-- | :-- |
| ≥ 2 roles, server-side authN/authZ | §2, FR-A*, INV-6 |
| Related entities with integrity constraints | §3, §8 |
| ≥ 3 workflows with acceptance criteria | §5 (W1–W4) |
| Multistate workflow | §6 |
| Server validation, consistent errors, UI states | §9.2, §9.3 |
| Filtering, sorting, pagination | FR-B1, FR-T1, FR-U6 |
| External integration | §7 |
| Invariant at server/DB boundary | §8 |
| Package CON | INV-1..3, §9.4 |
| Package AUD | §4.8, INV-5, §9.4 |
| Capacity/load testing | §9.5 |
