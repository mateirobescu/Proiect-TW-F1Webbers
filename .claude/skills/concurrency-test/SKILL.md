---
name: concurrency-test
description: Write or review CON-package tests for seat holds, confirmation and expiration races. Use when adding concurrency tests, debugging an over-allocation, or checking that the database really enforces seat uniqueness.
---

# concurrency-test

Context: package CON requires at least 20 concurrent requests against insufficient capacity, with responses and persisted state verified and no over-allocation. Integrity must be enforced by PostgreSQL, not just application code (see INV-1, INV-2, INV-3 in docs/requirements.md).

## Rules for these tests
- Run against a real PostgreSQL test database, never a mock. The point is to prove the database prevents the bad state.
- Fire requests truly in parallel (Promise.all over real HTTP calls or service calls with separate connections). Sequential loops prove nothing.
- Make results deterministic: fixed seed data, fixed seat counts, a short configurable HOLD_TTL (a few seconds) for expiry tests, no sleeps longer than needed. Prefer injecting the clock over waiting.
- Assert on persisted state, not only on responses: query the database afterwards.
- Reset data between tests; each test creates its own event and users.

## Scenarios to cover
1. Insufficient capacity: N >= 20 users each request seats where total demand exceeds supply. Assert exactly `capacity` seats are allocated, every other request got 409 INSUFFICIENT_CAPACITY (or SEAT_UNAVAILABLE), and no seat has two active allocations.
2. Same seat contention: 20+ users request the same seat. Exactly one 201, the rest 409.
3. Overlapping multi-seat requests: requests for overlapping sets (A+B, B+C, C+A). Assert all-or-nothing, no partial holds left behind, and no deadlock (all requests finish).
4. Confirm versus expire: a hold at the edge of expires_at with a confirm request and the expiry sweeper racing. Exactly one outcome wins: either tickets exist and the hold is CONFIRMED, or it is EXPIRED with no tickets. Never both, never duplicate tickets (INV-3, INV-4).
5. Repeated confirm/cancel: the same request sent concurrently several times is idempotent (one ticket set, one payment).
6. Last seats: many users, one remaining seat.

## Invariant queries to run after each test
- No seat has more than one active allocation.
- Allocated seats per event never exceed seats in the layout.
- Every CONFIRMED reservation has exactly one VALID ticket per seat; every EXPIRED or CANCELLED one has none valid.
- The audit log has one matching entry per state change.

## When a test fails
Find which guard is missing before changing the test: a unique/partial index, a conditional UPDATE ... WHERE status = 'HELD' AND expires_at > now(), a transaction boundary, or consistent lock ordering for multi-seat requests. Fix the cause at the database/transaction level.

Record the experiment and results for the CON ADR (docs/adr/, docs/packages/): alternatives tried, what failed, final choice, limitations.
