// Load test of the production server (docs/capacity.md):
//
//   npm run load                         three levels: 10, 50 and 100 clients
//   npm run load -- --clients 50         other levels, comma separated
//   npm run load -- --rate 100,200,300   a fixed number of actions per second instead
//   npm run load -- --seconds 60         longer (default 20 per level, after 4 of warm-up)
//   npm run load -- --save baseline      also writes load/results/baseline.json
//
// Every level starts from the same data and a new server process.
import { fork, execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';
import { brokenInvariants } from '../server/test/helpers/invariants.js';
import {
  RUN_DATABASE,
  SEED_DATABASE,
  databaseExists,
  dropDatabase,
  recreateDatabase,
  urlOf,
  withDatabase,
} from './database.js';
import { VISITORS, seed } from './seed.js';
import { createMigrator } from '../server/src/db/migrate.js';
import { MIX, createClient, createHttpClient } from './workload.js';

const PORT = 3100;
const WARM_UP_SECONDS = 4;
/** Requirements §9.5, for the middle level. */
const OBJECTIVES = { browse: 300, hold: 800, confirm: 800 };
const MAX_ERROR_SHARE = 0.01;

const { values: options } = parseArgs({
  options: {
    clients: { type: 'string', default: '10,50,100' },
    rate: { type: 'string' },
    seconds: { type: 'string', default: '20' },
    save: { type: 'string' },
  },
});
const seconds = Number(options.seconds);
const levels = (options.rate ?? options.clients).split(',').map(Number);
if (!levels.every((n) => n > 0) || !(seconds > 0)) throw new Error('Levels and seconds must be positive numbers');
if (options.save && !/^[\w-]+$/.test(options.save)) throw new Error('--save takes a simple name');

const execute = promisify(execFile);

/** What the database container used so far, from its control group; `null` without Docker. */
async function databaseUsage() {
  try {
    const files = ['/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/memory.stat'];
    const { stdout } = await execute('docker', ['compose', 'exec', '-T', 'db', 'cat', ...files]);
    const value = (name) => Number(stdout.match(new RegExp(`^${name} (\\d+)$`, 'm'))[1]);
    return { cpuMs: value('usage_usec') / 1000, memoryMb: (value('anon') + value('shmem')) / 1024 ** 2 };
  } catch {
    return null;
  }
}

/** Sessions for the visitors, and seeded holds that run out while the test is running. */
async function prepare(sessionSecret) {
  const cookies = Array.from({ length: VISITORS }, (_, i) => `load-visitor-${i}`);
  const hashes = cookies.map((token) => createHmac('sha256', sessionSecret).update(token).digest('hex'));
  return withDatabase(urlOf('DATABASE_URL', RUN_DATABASE), async (db) => {
    await db.query(
      `INSERT INTO sessions (user_id, token_hash, expires_at)
       SELECT u.id, h.hash, now() + interval '1 day'
         FROM unnest($hashes::text[]) WITH ORDINALITY h (hash, n)
         JOIN users u ON u.email = 'user' || (5000 + h.n) || '@example.test'`,
      { bind: { hashes } },
    );
    await db.query(
      `UPDATE reservations SET expires_at = now() + random() * $seconds * interval '1 second', created_at = now() - interval '4 minutes'
        WHERE status = 'HELD'`,
      { bind: { seconds: seconds + WARM_UP_SECONDS } },
    );
    const [events] = await db.query('SELECT id FROM events WHERE starts_at > now() ORDER BY starts_at');
    return { cookies: cookies.map((token) => `sid=${token}`), eventIds: events.map(({ id }) => id) };
  });
}

async function startServer(sessionSecret) {
  const server = fork('server/src/server.js', {
    execArgv: ['--import', './load/usage.js'],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(PORT),
      DATABASE_URL: urlOf('DATABASE_URL', RUN_DATABASE),
      SESSION_SECRET: sessionSecret,
      PAYMENT_PROVIDER: 'mock',
    },
  });
  const usage = () =>
    new Promise((resolve) => {
      server.once('message', resolve);
      server.send('usage');
    });
  const stop = () =>
    new Promise((resolve) => {
      if (server.exitCode !== null) return resolve();
      server.once('exit', resolve);
      server.kill('SIGTERM');
    });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) throw new Error('The server did not start');
    const answer = await fetch(`http://127.0.0.1:${PORT}/api/v1/health`).catch(() => null);
    if (answer?.ok) return { usage, stop };
    await sleep(100);
  }
  await stop();
  throw new Error('The server did not answer');
}

/** Looks at the API's connections a few times per second: are they working, idle, or waiting for a lock? */
function watchConnections() {
  const samples = [];
  let stopped = false;
  const done = withDatabase(urlOf('DATABASE_URL', RUN_DATABASE), async (db) => {
    while (!stopped) {
      const [[sample]] = await db.query(
        `SELECT count(*) FILTER (WHERE state = 'active')::int AS active,
                count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS "inTransaction",
                count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS "waitingForLock",
                count(*)::int AS open
           FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`,
      );
      samples.push(sample);
      await sleep(250);
    }
  });
  return async () => {
    stopped = true;
    await done;
    const mean = (field) => samples.reduce((sum, sample) => sum + sample[field], 0) / samples.length;
    return Object.fromEntries(['open', 'active', 'inTransaction', 'waitingForLock'].map((f) => [f, mean(f)]));
  };
}

/** Clients that always have one request under way. */
async function closedLoop(clients, until) {
  await Promise.all(
    clients.map(async (act) => {
      while (performance.now() < until) await act();
    }),
  );
}

/** Actions at fixed moments, whether or not the earlier ones are done. Waiting counts as latency. */
async function openLoop(clients, until, rate) {
  const started = performance.now();
  const running = new Set();
  for (let n = 0; ; n += 1) {
    const due = started + (n * 1000) / rate;
    if (due >= until) break;
    if (due > performance.now() + 1) await sleep(due - performance.now());
    const action = clients[n % clients.length](due).finally(() => running.delete(action));
    running.add(action);
  }
  await Promise.all(running);
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? 0;

function summarize(records, elapsedMs) {
  const actions = {};
  for (const name of Object.keys(MIX)) {
    const mine = records.filter((r) => r.name === name);
    const times = mine.map((r) => r.ms).sort((a, b) => a - b);
    actions[name] = {
      count: mine.length,
      p50: percentile(times, 0.5),
      p95: percentile(times, 0.95),
      p99: percentile(times, 0.99),
      refused: mine.filter((r) => r.status === 409).length,
      errors: mine.filter((r) => r.status !== 409 && !(r.status >= 200 && r.status < 300)).length,
    };
  }
  const errors = Object.values(actions).reduce((sum, { errors: n }) => sum + n, 0);
  return {
    actionsPerSecond: (records.length * 1000) / elapsedMs,
    requestsPerSecond: (records.reduce((sum, r) => sum + r.requests, 0) * 1000) / elapsedMs,
    errorShare: errors / records.length,
    statuses: records.reduce((all, { status }) => ({ ...all, [status]: (all[status] ?? 0) + 1 }), {}),
    actions,
  };
}

async function runLevel(level) {
  const sessionSecret = randomBytes(32).toString('hex');
  await recreateDatabase(RUN_DATABASE, SEED_DATABASE);
  const { cookies, eventIds } = await prepare(sessionSecret);
  const server = await startServer(sessionSecret);
  const http = createHttpClient(PORT);
  try {
    let records = [];
    let visitor = 0;
    const [held, bought] = [[], []];
    const clients = Array.from({ length: options.rate ? 200 : level }, (_, i) =>
      createClient({
        seed: 1000 + i,
        http,
        eventIds,
        held,
        bought,
        nextVisitor: () => cookies[visitor++ % cookies.length],
        record: (name, ms, status, requests) => records.push({ name, ms, status, requests }),
      }),
    );
    const load = (duration) => {
      const until = performance.now() + duration * 1000;
      return options.rate ? openLoop(clients, until, level) : closedLoop(clients, until);
    };
    await load(WARM_UP_SECONDS);

    records = [];
    const stopWatching = watchConnections();
    const [apiBefore, dbBefore] = [await server.usage(), await databaseUsage()];
    const own = performance.eventLoopUtilization();
    const started = performance.now();
    await load(seconds);
    const elapsedMs = performance.now() - started;
    const generatorBusy = performance.eventLoopUtilization(own).utilization;
    const [apiAfter, dbAfter] = [await server.usage(), await databaseUsage()];
    const connections = await stopWatching();
    const measured = records;

    const since = (after, before, field) => ((after[field] - before[field]) / elapsedMs) * 100;
    return {
      level,
      ...summarize(measured, elapsedMs),
      api: {
        cpuPercent: since(apiAfter, apiBefore, 'cpuMs'),
        loopBusyPercent: since(apiAfter, apiBefore, 'busyMs'),
        loopDelayP99Ms: apiAfter.loopDelayP99Ms,
        rssMb: apiAfter.rssMb,
      },
      database: dbBefore && dbAfter && { cpuPercent: since(dbAfter, dbBefore, 'cpuMs'), memoryMb: dbAfter.memoryMb },
      connections,
      generatorBusyPercent: generatorBusy * 100,
      brokenInvariants: await withDatabase(urlOf('DATABASE_URL', RUN_DATABASE), (db) => brokenInvariants(db)),
    };
  } finally {
    http.close();
    await server.stop();
  }
}

function meetsObjectives({ actions, errorShare }) {
  return (
    errorShare < MAX_ERROR_SHARE && Object.entries(OBJECTIVES).every(([name, limit]) => actions[name].p95 < limit)
  );
}

function print(result) {
  const { level, actions, api, database, connections } = result;
  const n = (value, digits = 0) => value.toFixed(digits);
  console.log(
    `\n${level} ${options.rate ? 'actions/s wanted' : 'clients'}: ${n(result.actionsPerSecond)} actions/s, ` +
      `${n(result.requestsPerSecond)} requests/s, ${n(result.errorShare * 100, 2)}% errors, ` +
      `objectives ${meetsObjectives(result) ? 'met' : 'MISSED'}`,
  );
  console.table(
    Object.fromEntries(
      Object.entries(actions).map(([name, a]) => [
        name,
        { count: a.count, 'p50 ms': n(a.p50), 'p95 ms': n(a.p95), 'p99 ms': n(a.p99), 'refused 409': a.refused, errors: a.errors },
      ]),
    ),
  );
  if (result.errorShare > 0) console.log('Answers by status:', result.statuses);
  console.log(
    `API: ${n(api.cpuPercent)}% CPU, event loop ${n(api.loopBusyPercent)}% busy, ${n(api.rssMb)} MB. ` +
      `Database: ${database ? `${n(database.cpuPercent)}% CPU, ${n(database.memoryMb)} MB` : 'not measured'}. ` +
      `Connections: ${n(connections.active, 1)} active, ${n(connections.inTransaction, 1)} idle in a transaction, ` +
      `${n(connections.waitingForLock, 1)} waiting for a lock, of ${n(connections.open, 1)}. ` +
      `Generator ${n(result.generatorBusyPercent)}% busy.`,
  );
  console.log(
    result.brokenInvariants.length === 0
      ? 'Invariants hold.'
      : `BROKEN INVARIANTS: ${JSON.stringify(result.brokenInvariants)}`,
  );
}

if (!(await databaseExists(SEED_DATABASE))) await seed();
// The data may be older than the newest migration.
await withDatabase(urlOf('DATABASE_OWNER_URL', SEED_DATABASE), (db) => createMigrator(db, { logger: undefined }).up());
const postgres = await withDatabase(urlOf('DATABASE_URL', SEED_DATABASE), async (db) => {
  const [[{ version }]] = await db.query(`SELECT current_setting('server_version') AS version`);
  return version;
});
const environment = {
  date: new Date().toISOString(),
  machine: `${os.cpus()[0].model}, ${os.cpus().length} cores, ${Math.round(os.totalmem() / 1024 ** 3)} GB`,
  system: `${os.type()} ${os.release()}`,
  loadAverageBefore: os.loadavg()[0],
  node: process.version,
  poolMax: Number(process.env.DB_POOL_MAX ?? 10),
  postgres,
};
console.log(environment);

const results = [];
for (const level of levels) {
  const result = await runLevel(level);
  results.push(result);
  print(result);
}
await dropDatabase(RUN_DATABASE);
if (options.save) {
  const file = `load/results/${options.save}.json`;
  const mode = options.rate ? 'rate' : 'clients';
  await writeFile(file, `${JSON.stringify({ environment, mode, seconds, mix: MIX, results }, null, 2)}\n`);
  console.log(`\nWritten to ${file}`);
}
if (results.some((result) => result.brokenInvariants.length > 0)) process.exitCode = 1;
