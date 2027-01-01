// Four ways to give a seat to only one of many buyers (ADR 0001):
//
//   npm run load:strategies                     about a minute and a half
//   npm run load:strategies -- --only Map       only the scenarios with this in their name
//   npm run load:strategies -- --attempts 3     give up after three attempts
//   npm run load:strategies -- --save name      also writes load/results/name.json
//
// Everything except the choice of the seats is the same for all four, and the
// strategies take turns, so that other work on this computer disturbs them alike.
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { QueryTypes, Transaction } from 'sequelize';
import { createMigrator } from '../server/src/db/migrate.js';
import { createSeatAllocator } from '../server/src/services/allocateSeats.js';
import { brokenInvariants } from '../server/test/helpers/invariants.js';
import { RUN_DATABASE, SEED_DATABASE, databaseExists, dropDatabase, recreateDatabase, urlOf, withDatabase } from './database.js';
import { seed } from './seed.js';

const { values: options } = parseArgs({
  options: {
    rounds: { type: 'string', default: '20' },
    attempts: { type: 'string', default: '100' },
    only: { type: 'string', default: '' },
    save: { type: 'string' },
  },
});
const rounds = Number(options.rounds);
const maxAttempts = Number(options.attempts);
if (!(rounds > 0) || !(maxAttempts > 0)) throw new Error('--rounds and --attempts must be positive numbers');
if (options.save && !/^[\w-]+$/.test(options.save)) throw new Error('--save takes a simple name');

const CLIENTS = 30;
const WARM_UP_ROUNDS = 2;
const LAYOUT = { version: 1, sections: [{ id: 'A', name: 'Stalls' }] };
const IS_FREE = `NOT EXISTS (SELECT 1 FROM tickets t WHERE t.seat_id = s.id AND t.status IN ('HELD', 'VALID'))`;

const any = (quantity) => ({ seatIds: [], places: [{ sectionId: 'A', quantity }] });
const these = (...seatIds) => ({ seatIds, places: [] });
const times = (n) => Array.from({ length: n }, (_, i) => i);

/**
 * `requests` arrive at the same moment. In the last three, each client asks again
 * as soon as it has an answer, until nothing is left. `possible` is how many
 * requests can succeed.
 */
const SCENARIOS = {
  'CON-1: 25 buyers, 10 seats': { seats: 10, possible: 10, requests: () => times(25).map(() => any(1)) },
  'CON-1b: 20 buyers of 2, 15 seats': { seats: 15, possible: 7, requests: () => times(20).map(() => any(2)) },
  'CON-2: 25 buyers, same seat': { seats: 1, possible: 1, requests: ([a]) => times(25).map(() => these(a)) },
  'CON-3: 24 buyers, overlapping pairs': {
    seats: 3,
    possible: 1,
    requests: ([a, b, c]) => {
      const pairs = [[a, b], [b, c], [c, a], [b, a], [c, b], [a, c]];
      return times(24).map((i) => these(...pairs[i % 6]));
    },
  },
  'Rush: 30 clients, one event of 300 seats': { seats: 300, possible: 150, events: 1, rounds: 3 },
  'Map: 30 clients, one event, everyone picks other seats': {
    seats: 300,
    possible: 150,
    events: 1,
    rounds: 5,
    /** The five pairs of seats that client `i` asks for, one after another. */
    picks: (seatIds, i) => times(5).map((n) => these(...seatIds.slice(10 * i + 2 * n, 10 * i + 2 * n + 2))),
  },
  'Spread: 30 clients, 30 events of 10 seats': { seats: 10, possible: 150, events: CLIENTS, rounds: 3 },
};

// Sequelize reports every commit that SERIALIZABLE refuses. They are counted below.
const warn = console.warn;
console.warn = (...args) => String(args[0]).startsWith('Committing transaction') || warn(...args);

class Refused extends Error {}

/** Conflicts after which the same request may still succeed. */
const RETRY = { '40001': 'serialization', '40P01': 'deadlock', '23505': 'seat taken' };

function createStrategies(db) {
  const select = (sql, bind, transaction) => db.query(sql, { bind, transaction, type: QueryTypes.SELECT });
  const lockRows = createSeatAllocator({ sequelize: db, select });

  /** Reads which seats are free and hopes that they still are when the tickets are written. */
  async function look(event, { seatIds, places }, transaction) {
    const [{ sectionId, quantity } = {}] = places;
    const seats = quantity
      ? await select(
          `SELECT s.id, s.price_cents AS "priceCents" FROM seats s
            WHERE s.event_id = $eventId AND s.section_id = $sectionId AND ${IS_FREE}
            ORDER BY length(s.row_label), s.row_label, s.seat_number LIMIT $quantity`,
          { eventId: event.id, sectionId, quantity },
          transaction,
        )
      : await select(
          `SELECT s.id, s.price_cents AS "priceCents" FROM seats s WHERE s.id = ANY($seatIds::uuid[]) AND ${IS_FREE}`,
          { seatIds },
          transaction,
        );
    if (seats.length < (quantity ?? seatIds.length)) throw new Refused();
    return seats;
  }

  return {
    /** The code of the application. */
    'row locks': {
      allocate: async (...args) => {
        try {
          return await lockRows(...args);
        } catch (error) {
          if (error.name === 'AppError') throw new Refused();
          throw error;
        }
      },
    },
    'retry only': { allocate: look },
    SERIALIZABLE: { allocate: look, isolationLevel: Transaction.ISOLATION_LEVELS.SERIALIZABLE },
    'advisory lock': {
      allocate: async (event, request, transaction) => {
        await select('SELECT pg_advisory_xact_lock(hashtextextended($id, 0))', { id: event.id }, transaction);
        return look(event, request, transaction);
      },
    },
  };
}

/** One hold, with the statements of `reservations.hold` around the choice of the seats. */
async function holdOnce(db, { allocate, isolationLevel }, event, userId, request) {
  const run = (sql, bind, transaction) => db.query(sql, { bind, transaction });
  await db.transaction({ isolationLevel }, async (transaction) => {
    await run('SELECT id FROM users WHERE id = $userId FOR NO KEY UPDATE', { userId }, transaction);
    await run('SELECT * FROM events WHERE id = $id FOR SHARE', { id: event.id }, transaction);
    await run(
      `SELECT count(*) FROM reservations WHERE user_id = $userId AND status = 'HELD' AND expires_at > now()`,
      { userId },
      transaction,
    );
    const seats = await allocate(event, request, transaction);
    const id = randomUUID();
    await run(
      `INSERT INTO reservations (id, user_id, event_id, expires_at, total_cents)
       VALUES ($id, $userId, $eventId, now() + interval '5 minutes', $total)`,
      { id, userId, eventId: event.id, total: seats.reduce((sum, { priceCents }) => sum + priceCents, 0) },
      transaction,
    );
    await run(
      `INSERT INTO tickets (reservation_id, seat_id, event_id, owner_id, price_cents)
       SELECT $id, s.id, s.event_id, $userId, s.price_cents FROM seats s WHERE s.id = ANY($seatIds::uuid[])`,
      { id, userId, seatIds: seats.map((seat) => seat.id) },
      transaction,
    );
    await run(
      `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, event_id, reservation_id, outcome)
       VALUES ('USER', $userId, 'HOLD_CREATED', 'reservation', $id, $eventId, $id, 'SUCCESS')`,
      { id, userId, eventId: event.id },
      transaction,
    );
  });
}

/** Repeats a hold after a conflict, a little later each time, and notes what happened. */
async function hold(db, strategy, event, userId, request) {
  const started = performance.now();
  const conflicts = [];
  let outcome;
  while (!outcome) {
    try {
      await holdOnce(db, strategy, event, userId, request);
      outcome = 'ok';
    } catch (error) {
      const conflict = RETRY[error.original?.code];
      if (conflict) {
        conflicts.push(conflict);
        if (conflicts.length >= maxAttempts) outcome = 'gaveUp';
        else await sleep(Math.random() * Math.min(50, 2 ** conflicts.length));
      } else if (error instanceof Refused) outcome = 'refused';
      else throw error;
    }
  }
  const attempts = conflicts.length + (outcome === 'gaveUp' ? 0 : 1);
  return { outcome, attempts, conflicts, ms: performance.now() - started };
}

async function createEvent(db, seats) {
  const [[event]] = await db.query(
    `INSERT INTO events (organizer_id, title, venue, starts_at, status, layout, published_at)
     SELECT id, 'Strategy test', 'Hall', now() + interval '30 days', 'PUBLISHED', $layout::jsonb, now()
       FROM users WHERE role = 'ORGANIZER' LIMIT 1 RETURNING id`,
    { bind: { layout: JSON.stringify(LAYOUT) } },
  );
  const [made] = await db.query(
    `INSERT INTO seats (event_id, section_id, row_label, seat_number, price_cents)
     SELECT $id, 'A', chr(65 + (n - 1) / 20), (n - 1) % 20 + 1, 5000 FROM generate_series(1, $seats::int) n
     RETURNING id`,
    { bind: { id: event.id, seats } },
  );
  return { id: event.id, layout: LAYOUT, seatIds: made.map(({ id }) => id) };
}

let nextUser = 0;
async function playRound(db, strategy, scenario, userIds) {
  const events = await Promise.all(times(scenario.events ?? 1).map(() => createEvent(db, scenario.seats)));
  const user = () => userIds[nextUser++ % userIds.length];
  const started = performance.now();
  const records = [];
  if (scenario.requests) {
    const requests = scenario.requests(events[0].seatIds);
    records.push(...(await Promise.all(requests.map((request) => hold(db, strategy, events[0], user(), request)))));
  } else {
    await Promise.all(
      times(CLIENTS).map(async (i) => {
        const event = events[i % events.length];
        for (const request of scenario.picks?.(event.seatIds, i) ?? []) {
          records.push(await hold(db, strategy, event, user(), request));
        }
        if (scenario.picks) return;
        let record;
        do {
          record = await hold(db, strategy, event, user(), any(2));
          records.push(record);
        } while (record.outcome !== 'refused');
      }),
    );
  }
  const elapsedMs = performance.now() - started;
  const broken = (await Promise.all(events.map(({ id }) => brokenInvariants(db, id)))).flat();
  return { records, elapsedMs, broken };
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;

function summarize(played, possible) {
  const records = played.flatMap((round) => round.records);
  const count = (outcome) => records.filter((record) => record.outcome === outcome).length;
  const ms = records.map((record) => record.ms).sort((a, b) => a - b);
  const conflicts = {};
  for (const name of records.flatMap((record) => record.conflicts)) conflicts[name] = (conflicts[name] ?? 0) + 1;
  const elapsed = played.map((round) => round.elapsedMs).sort((a, b) => a - b);
  return {
    possible: possible * played.length,
    ok: count('ok'),
    refused: count('refused'),
    gaveUp: count('gaveUp'),
    attemptsPerRequest: records.reduce((sum, r) => sum + r.attempts, 0) / records.length,
    mostAttempts: Math.max(...records.map((r) => r.attempts)),
    conflicts,
    p50: percentile(ms, 0.5),
    p95: percentile(ms, 0.95),
    max: ms.at(-1),
    roundMs: percentile(elapsed, 0.5),
    holdsPerSecond: (1000 * count('ok')) / elapsed.reduce((sum, n) => sum + n, 0),
    brokenInvariants: played.flatMap((round) => round.broken),
  };
}

if (!(await databaseExists(SEED_DATABASE))) await seed();
await withDatabase(urlOf('DATABASE_OWNER_URL', SEED_DATABASE), (db) => createMigrator(db, { logger: undefined }).up());
await recreateDatabase(RUN_DATABASE, SEED_DATABASE);

const environment = {
  date: new Date().toISOString(),
  machine: `${os.cpus()[0].model}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 1024 ** 3)} GB`,
  loadAverageBefore: os.loadavg()[0],
  node: process.version,
  maxAttempts,
  rounds,
};
const results = {};
await withDatabase(
  urlOf('DATABASE_URL', RUN_DATABASE),
  async (db) => {
    const [[{ version }]] = await db.query(`SELECT current_setting('server_version') AS version`);
    environment.postgres = version;
    console.log(environment);
    const [users] = await db.query(`SELECT id FROM users WHERE role = 'ATTENDEE' ORDER BY id`);
    const userIds = users.map(({ id }) => id);
    const strategies = Object.entries(createStrategies(db));

    for (const [title, scenario] of Object.entries(SCENARIOS)) {
      if (!title.includes(options.only)) continue;
      const played = Object.fromEntries(strategies.map(([name]) => [name, []]));
      const measured = scenario.rounds ?? rounds;
      const warmUp = scenario.rounds ? 1 : WARM_UP_ROUNDS;
      for (let round = -warmUp; round < measured; round += 1) {
        for (const i of times(strategies.length)) {
          const [name, strategy] = strategies[(i + round + warmUp) % strategies.length];
          const result = await playRound(db, strategy, scenario, userIds);
          if (round >= 0) played[name].push(result);
        }
      }
      results[title] = Object.fromEntries(
        Object.entries(played).map(([name, all]) => [name, summarize(all, scenario.possible)]),
      );
      console.log(`\n${title}`);
      console.table(
        Object.fromEntries(
          Object.entries(results[title]).map(([name, r]) => [
            name,
            {
              'ok / possible': `${r.ok} / ${r.possible}`,
              'gave up': r.gaveUp,
              'attempts each': r.attemptsPerRequest.toFixed(2),
              most: r.mostAttempts,
              'p50 ms': Math.round(r.p50),
              'p95 ms': Math.round(r.p95),
              'max ms': Math.round(r.max),
              'holds/s': Math.round(r.holdsPerSecond),
              conflicts: Object.entries(r.conflicts).map(([what, n]) => `${n} ${what}`).join(', '),
              broken: r.brokenInvariants.length,
            },
          ]),
        ),
      );
    }
  },
  { poolMax: CLIENTS },
);
await dropDatabase(RUN_DATABASE);
if (options.save) {
  const file = `load/results/${options.save}.json`;
  await writeFile(file, `${JSON.stringify({ environment, results }, null, 2)}\n`);
  console.log(`\nWritten to ${file}`);
}
if (Object.values(results).some((byName) => Object.values(byName).some((r) => r.brokenInvariants.length > 0))) {
  process.exitCode = 1;
}
