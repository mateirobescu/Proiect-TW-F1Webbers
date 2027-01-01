# Capacity

How much load the application takes, measured on 2027-01-01 with the finished application. The objectives come from [requirements](requirements.md) §9.5.

**In short:** one API process with one database serves **about 200 actions per second** well within the objectives, and up to 300 with less to spare. The limit is the CPU of the database. The middle load level (50 clients that never pause) meets all objectives, but for browsing **only by about a tenth**, and on a busier computer it missed that one. No request failed and no seat was sold twice at any level.

## How to repeat it

```bash
npm run db:up
npm run load -- --seconds 12
```

The first run creates the data (about 25 seconds, 260 MB in the database `tickets_load_seed`); three levels then take a bit more than a minute and a half. Every level works on a fresh copy, `tickets_load`, with a new server process. Your development data is never touched. More options are explained at the top of [run.js](../load/run.js); `npm run load:seed` makes the data again.

The generator is a small Node program without dependencies instead of k6 or Artillery, which the course gives as examples. This way nothing has to be installed, and it can check our invariants afterwards.

## Test setup

| | |
| :-- | :-- |
| Machine | Apple M1 Pro, 8 cores, 16 GB, macOS (Darwin 25.3). A desktop in normal use: other programs were running |
| Database | PostgreSQL 17.12 in Docker, whose virtual machine has **2 CPUs** and 2 GB |
| API | Node 26.7, one process, production mode, 10 database connections, mock payments |
| Generator | On the same machine; about 10 % busy, so it did not hold the results back |
| Data | 1,000 events, 231,000 seats, 50,000 reservations, 100,000 tickets, 278,000 audit entries, 25,000 users |
| Each level | 4 s warm-up, then 12 s measured (10 s for fixed rates) |

**Actions:** 70 % browse the list (with pages, search, sorting by price, "available only"), 15 % open an event and its seat map, 10 % hold 1 to 4 places, 4 % confirm, 1 % cancel. Popular events get most of the visits, so sold seats and refusals happen. The 1,905 holds in the data run out one after another during the test, and the sweeper runs as usual.

**A client is not a person.** It sends the next request as soon as it has the answer. 200 actions per second is what about 1,000 people cause if each does something every five seconds.

**Not included:** logging in (a password hash is slow on purpose), sending the pages themselves, the network, a real payment service.

## Results

Times in milliseconds. "Refused" are the expected 409 answers; errors would be everything else that is not a success.

| Clients | Actions/s | Browse p50 / p95 | Event p50 / p95 | Hold p50 / p95 | Confirm p50 / p95 | Refused | Errors | API CPU | Database CPU (of 200 %) |
| --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| 10 | 330 | 14 / 177 | 13 / 24 | 34 / 51 | 42 / 67 | 11 | 0 | 38 % | 175 % |
| 50 | 339 | 92 / 260 | 163 / 231 | 265 / 358 | 349 / 435 | 16 | 0 | 39 % | 178 % |
| 100 | 320 | 202 / 369 | 385 / 469 | 592 / 685 | 764 / 898 | 23 | 0 | 37 % | 176 % |

Memory: 160 to 190 MB for the API, 175 MB for the database (without the file cache).

Between 10 and 100 clients the throughput stays the same and only the waiting grows: the system is already full with 10. The objectives are set for the middle level. 100 clients miss them: browsing and confirming take longer than allowed.

**The middle level against the objectives**, five runs on each day:

| Objective | Limit | 2027-01-01 | | 2026-12-27 |
| :-- | --: | :-- | :-- | :-- |
| Browse p95 | 300 ms | 260 to 268 ms | met in 5 of 5 | 283 to 395 ms, met in 2 of 5 |
| Hold p95 | 800 ms | 350 to 401 ms | met in 5 of 5 | 489 to 729 ms, met in 5 of 5 |
| Confirm p95 | 800 ms | 435 to 522 ms | met in 5 of 5 | 584 to 1,132 ms, met in 4 of 5 |
| Unexpected errors | 1 % | 0 % | met | 0 % |

Nothing was made faster between the two days. We think that the computer was busier on the first, because it was also used for other things. So these objectives are met with little to spare.

## Sustainable capacity

Here actions start at a fixed rate, whether or not earlier ones are done. Time spent waiting for a turn counts.

| Wanted per second | Reached | Browse p95 | Hold p95 | Confirm p95 | Database CPU | Objectives |
| --: | --: | --: | --: | --: | --: | :-- |
| 200 | 200 | 49 | 34 | 33 | 101 % | met |
| 250 | 250 | 59 | 53 | 70 | 126 % | met |
| 300 | 299 | 94 | 55 | 71 | 152 % | met |
| 350 | 343 | 231 | 564 | 681 | 171 % | met, but falling behind |

Times are p95 in milliseconds. At 350 the system no longer keeps up, and the queue grows: on 2026-12-27 it reached 306 and waited up to 3 seconds. We count on **200 per second**: there the database has almost half of its CPU left for busier moments.

## The bottleneck

**The CPU of the database.** It uses 175 to 178 % of its 200 % at every level, while the API process is at about 40 % of one core. The other suspects of the requirements were checked:

- **Row locks:** at most 0.1 connections were waiting for a lock on average, although holds went mostly to the popular events.
- **Connection pool:** 5, 10 and 20 connections gave 207, 222 and 248 actions/s with 50 clients on 2026-12-27. That is within the noise of that day (the same code reached 222 to 286), so the pool stays at 10 (`DB_POOL_MAX`).
- **Sweeper:** it ran in every level with holds to expire, and the objectives for fixed rates were met meanwhile. Its share was not measured separately.

### What the test found and we fixed

The first measurement missed the objectives at every level. The query plans showed two causes in the event list:

1. To count free seats, the reservation of **every** ticket was looked up to see whether its time had run out. Sorting by price did this 54,000 times. It only matters for tickets in checkout, so now only those are looked up ([liveSql.js](../server/src/services/liveSql.js)).
2. PostgreSQL compiled these queries (JIT) because it overrated their cost: 117 of 217 ms. JIT is now off for our connections ([sequelize.js](../server/src/db/sequelize.js)).

| Query, alone on the database | Before | After |
| :-- | --: | --: |
| List sorted by price | 187 ms | 37 ms |
| Count for "available only" | 141 ms | 27 ms |
| List, page 5 | 23 ms | 5 ms |

| Clients | Actions/s before → after | Browse p95 before → after | Hold p95 before → after | Confirm p95 before → after |
| --: | :-- | :-- | :-- | :-- |
| 10 | 88 → 300 | 1,028 → 191 | 79 → 68 | 94 → 82 |
| 50 | 79 → 234 | 1,405 → 348 | 1,443 → 628 | 1,792 → 774 |
| 100 | 85 → 318 | 1,676 → 370 | 2,723 → 743 | 3,857 → 910 |

Same data, same actions, same settings, a few minutes apart, on 2026-12-27.

### What would help next

- Store the number of seats and the lowest and highest price with the event when it is published. The list now adds them up from the seat rows each time, for all events when it sorts by price. This should move the middle level well below its objective. Not built, because the objective is met and the numbers would have to be kept in step with the seats.
- Give the database more than 2 CPUs.
- A second API process would not help yet. It would also need shared rate limits, because the counters live in the process.

## After every level

The invariants of [testing.md](testing.md) §6.1 are checked over the whole database: no seat has two live tickets, tickets follow their reservation, money and tickets match, and every change has exactly one audit entry. They held after every level of every run.

## Limits of this test

- 12 seconds per level show the short-term behaviour, not what hours of use or a growing audit log do.
- API, database and generator share one computer that was also used for other things. Repeated runs differ by up to 30 %.
- The numbers describe this machine and must not be compared with those of other computers.

The raw results are in [load/results](../load/results). From 2027-01-01: `final`, `final-repeated` (the middle level four more times) and `final-rate`. From 2026-12-27: `before`, `after`, `repeated`, `rate` and `pool-5`, `pool-10`, `pool-20`.
