# CON — Concurrency and consistency

**Requirement:** concurrent holds against limited seats never over-allocate; expiry and confirmation never both succeed.

**Approach:** ordered row locks, guarded status updates and a partial unique index as the last line of defence. See [ADR 0001](../adr/0001-con-seat-allocation.md).

| Part | State on 2027-01-01 |
| :-- | :-- |
| Database guards (INV-1 to INV-4) | in place; sequential tests in [schema.test.js](../../server/test/integration/schema.test.js) |
| Hold, confirm, cancel, expire | built: [reservations.js](../../server/src/services/reservations.js), [allocateSeats.js](../../server/src/services/allocateSeats.js) |
| Concurrent scenarios CON-1 to CON-14 ([testing.md](../testing.md) §6) | pass, 20 rounds for the races: [con.test.js](../../server/test/concurrency/con.test.js) |
| Check-in against a second scanner and against cancellation (INV-8) | built: [checkIns.js](../../server/src/services/checkIns.js); it locks the same reservation row as a cancellation |
| Negative control | done by hand, five guards; results in the ADR |
| Comparison with retry only, `SERIALIZABLE` and an advisory lock | measured: [strategies.js](../../load/strategies.js); results in the ADR |

Run the tests with `npm run test:concurrency` and the comparison with `npm run load:strategies`.
