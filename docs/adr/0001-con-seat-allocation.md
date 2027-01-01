# 0001. CON: how seats are allocated without double-booking

- Status: accepted on 2027-01-01 (built, tested and compared with three other strategies)
- Date: 2026-12-27, comparison added 2027-01-01
- Deciders: Buzatu Mihai-Florian, Caraenache Stefan, Robescu Matei-Gabriel

## Problem

Many users compete for few seats, and a hold can expire at the moment its owner confirms it. The system must keep:

- **INV-1:** a seat never has two live (`HELD` or `VALID`) tickets.
- **INV-3:** expiry and confirmation never both succeed, and never create duplicate tickets.
- **INV-4:** ticket status always matches the reservation ([requirements](../requirements.md) §8).

The course requires at least 20 concurrent requests against insufficient capacity, with no over-allocation.

## Alternatives

| Option | How it works | Strength | Why not chosen |
| :-- | :-- | :-- | :-- |
| Mutex in the Node process | one request at a time per event | simple | wrong with two instances; not enforced at the database |
| Check, then insert | read free seats, then write | simple | two requests read "free" and both write |
| SQLite | one writer at a time | no server to run | no row locks: all writes queue behind one lock. Instructor approved PostgreSQL (D5) |
| Holder column on `seats` | `UPDATE … WHERE holder IS NULL` | atomic, one statement | repeats what tickets already say, so the two can disagree; loses history |
| Unique index only, retry on conflict | insert and see who fails | little code | measured: about 10 attempts per request in a rush for the best seats |
| `SERIALIZABLE` + retry | PostgreSQL detects conflicts | few explicit locks | measured: as many retries, even between buyers of different events |
| Advisory lock per event | one hold at a time per event | no deadlocks between holds | measured: 2.5 times slower when people pick different seats of one event |
| **Ordered row locks + unique index** | lock the rows involved; the index refuses what slips through | only overlapping requests wait | needs a fixed lock order |

## Decision

Use READ COMMITTED transactions with explicit row locks, and let constraints have the last word.

1. **Constraint:** partial unique index on `tickets(seat_id) WHERE status IN ('HELD','VALID')`. It holds even if the service code is wrong.
2. **Locks in a hold, always in this order:** user row (hold limit), event row `FOR SHARE` (so an event cannot be cancelled underneath), stale reservations by id (lazy expiry), seats by id. Best-available uses `FOR UPDATE SKIP LOCKED`, then retries once with blocking locks before refusing.
3. **Expire against confirm:** both are one guarded `UPDATE reservations … WHERE status='HELD' AND …expires_at…`. The second waits for the row lock, re-reads the row and changes nothing.
4. **Ticket status:** a foreign key `(reservation_id, reservation_status) → reservations (id, status) ON UPDATE CASCADE` plus a generated `status` column. Rejected: triggers (the team does not want PL/pgSQL) and updating both tables from service code (one forgotten statement leaves a seat blocked).
5. **Expiry:** lazy check inside each guarded write, plus a sweeper for cleanup (D4).

Ordered locks were preferred because only requests for the same seats wait for each other. The comparison below confirms this for seats picked on the map. For best-available places in a rush it does not: there an advisory lock is about as fast. We keep row locks because they are much faster on the map, about equal elsewhere, and already built and tested.

## Experiment / test

**Sequential**, on the real database ([schema.test.js](../../server/test/integration/schema.test.js)): second live ticket refused (INV-1), foreign seat refused (INV-2), duplicate refused (INV-3), status cascade (INV-4).

**Concurrent** ([con.test.js](../../server/test/concurrency/con.test.js)): CON-1 to CON-14 of [testing.md](../testing.md) §6. Each request uses its own database connection (pool of 30); CON-1 goes through HTTP. After every round, the invariant queries check what is stored, including the audit log.

```bash
npm run db:up
npm run test:concurrency
```

Results on 2026-12-27, check-in on 2026-12-28 (macOS, Node 26.7, PostgreSQL 17.12 in Docker). All 17 tests pass; the whole file takes about 20 s.

| Scenario | Rounds | Result, the same in every round |
| :-- | --: | :-- |
| 25 requests, 10 seats (CON-1) | 1 | 10 × `201`, 15 × `409` |
| 20 requests for 2 of 15 seats (CON-1b) | 20 | 7 succeed, 13 refused, 1 seat left |
| 20 requests for 20 of 90 seats (CON-1c) | 20 | 4 succeed, 16 refused, 10 seats left |
| 25 requests, same seat (CON-2) | 20 | 1 succeeds, 24 refused |
| 24 requests, overlapping pairs in every order (CON-3) | 20 | 1 succeeds, no deadlock |
| confirm against expiry (CON-5) | 40 | one of the two, never both; money refunded when expiry wins |
| same confirmation 10 times at once (CON-6) | 20 | 1 payment, 1 set of tickets |
| confirm against cancel (CON-9) | 20 | cancelled, no live ticket |
| event cancelled during 20 holds (CON-10) | 20 | no live ticket |
| 10 scanners, same ticket (CON-13) | 20 | 1 lets it in, 9 answer `TICKET_USED` |
| check-in against cancel (CON-14) | 20 | one of the two, never both; both outcomes occurred |

**Negative control**, done by hand: remove one guard, run the tests, put it back.

| Removed | What the tests reported |
| :-- | :-- |
| seat locks; unique index kept | no double booking, but buyers refused while seats were free: 2 of 7 possible holds succeeded (CON-1b), 3 of 10 (CON-1) |
| seat locks **and** unique index | double booking: 17 of 25 users got the same seat (CON-2) |
| status and time guard of the confirmation | tickets issued after a cancellation or expiry (CON-5, CON-6, CON-9) |
| fixed lock order and deadlock retry | `deadlock detected` (CON-3) |
| reservation lock of the check-in | the same ticket used and its reservation cancelled (CON-14) |

So the index alone keeps the data correct, and the locks are what makes refusals correct too.

### Comparison of four strategies

[strategies.js](../../load/strategies.js) runs the same hold transaction four times; only the way of choosing the seats differs. "Row locks" is the code of the application. The others read the free seats and write the tickets, and the first two start again after a conflict, with a short random pause.

```bash
npm run load:strategies                   # about a minute and a half
npm run load:strategies -- --attempts 3   # give up after three attempts
```

Measured on 2027-01-01 on an Apple M1 Pro with other programs running, PostgreSQL 17.12 in Docker, 30 connections, 50,000 older reservations. Two numbers are two runs.

**No strategy sold a seat twice, and with enough attempts each one sold every seat it could.** They differ in the work that takes:

| Scenario | | Row locks | Retry only | `SERIALIZABLE` | Advisory lock |
| :-- | :-- | --: | --: | --: | --: |
| CON-1: 25 buyers, 10 seats | attempts per request | 1 | 5.1 / 5.2 | 6.0 / 6.0 | 1 |
| | p95, ms | 47 / 48 | 161 / 164 | 200 / 192 | 69 / 62 |
| CON-2: 25 buyers, same seat | attempts per request | 1 | 1.8 / 1.9 | 2.0 / 2.0 | 1 |
| | p95, ms | 46 / 48 | 46 / 46 | 51 / 51 | 43 / 47 |
| Rush: 30 clients, best places of one event | attempts per request | 1 | 9.9 / 9.4 | 12.4 / 13.2 | 1 |
| | holds per second | 175 / 269 | 53 / 57 | 41 / 39 | 222 / 207 |
| | p95, ms | 482 / 217 | 1456 / 1454 | 2157 / 1982 | 145 / 157 |
| Map: 30 clients, one event, different seats | attempts per request | 1 | 1 | 9.2 / 9.6 | 1 |
| | holds per second | **588 / 582** | 746 / 753 | 70 / 69 | 229 / 240 |
| Spread: 30 clients, 30 events | attempts per request | 1 | 1 | 9.1 / 8.5 | 1 |
| | holds per second | 376 / 412 | 481 / 519 | 50 / 51 | 448 / 457 |

CON-1b behaves like CON-1, and CON-3 like CON-2. No run had a deadlock. Raw results: `strategies`, `strategies-repeated`, `strategies-3-attempts` and `strategies-map` in [load/results](../../load/results).

- **Retry only** is the fastest without conflicts, because it sends fewer statements. In a rush everybody tries for the same best seats and all but one start again. With a limit of three attempts, 409 of 500 requests gave up and only 91 of 200 seats were sold (CON-1). The buyers were told no while seats were free.
- **`SERIALIZABLE`** also fails where nothing conflicts. PostgreSQL remembers what was read by index page, and buyers of different events share pages. Most of it comes from the check of the hold limit: without that query, "Spread" needed 1.3 attempts in a single trial.
- **The advisory lock** is simple and steady, but everybody in an event waits for everybody else, also for other seats.
- **Row locks** never repeat work. Their weak spot is the rush; see the first limitation.

## Limitations

- In a rush for best-available places, the quick `SKIP LOCKED` attempt often finds seats that were sold a moment ago (130 of 180 requests in one check). The request then waits for the whole section, like with an advisory lock. Repeating the quick attempt up to five times gave 323 holds per second in a single trial with a temporary copy, against 175 to 269 without; this is not built.
- The comparison ran on one computer, next to the database. With a slower network, strategies with more statements or more attempts lose more.
- `reservations.status` is now part of a key referenced by a foreign key, so changing it locks the whole row (`FOR UPDATE`). That blocks inserts that reference the reservation, such as payments, until commit. A transaction must lock the reservation before it inserts such rows, or two of them can deadlock. Checked with two `psql` sessions: `FOR KEY SHARE NOWAIT` is refused during a status update and granted during an update of an ordinary column.
- The database does not refuse a reservation with no tickets. The hold inserts both in one transaction; such a row would block no seat.
- The lock order is a convention in code. Deadlocks that slip through (`40P01`) are retried a bounded number of times.
- A refund is not part of the transaction that cancels: until the provider answers, the reservation shows it as pending, and the sweeper repeats it.
- One PostgreSQL instance; clock skew between several API instances would shift expiry slightly.
