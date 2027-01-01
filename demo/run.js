// The live demonstration (docs/demo.md): what the packages CON and AUD promise, shown on the real application.
//
//   npm run demo                 waits for Enter before each part, and then stays open for a look around
//   npm run demo -- --no-wait    runs through and ends; exit code 1 if anything is not as it should be
//
// It starts the production build on a database of its own, which is made again every time.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { DEMO_DATABASE, createSchema, recreateDatabase, urlOf, withDatabase } from '../load/database.js';
import { BUYER_EMAILS, DEMO_EMAILS, addDemoData } from '../server/src/cli/demoData.js';
import { loadConfig } from '../server/src/config/index.js';
import { createSequelize } from '../server/src/db/sequelize.js';
import { checkAudit } from '../server/src/services/auditCheck.js';
import { brokenInvariants } from '../server/test/helpers/invariants.js';

const { values: options } = parseArgs({ options: { 'no-wait': { type: 'boolean', default: false } } });
const live = !options['no-wait'] && process.stdin.isTTY;

const PORT = 3300;
const SITE = `http://localhost:${PORT}`;
/** For a database that exists only for this demonstration. */
const PASSWORD = 'live-demo-2027';
/** Long enough to show the seat map in between, short enough to wait for. */
const HOLD_SECONDS = live ? 45 : 6;
const SEATS = 10;
const PEOPLE = 25;
const [ADMIN, ORGANIZER] = DEMO_EMAILS;
const DAY = 86_400_000;

Object.assign(process.env, {
  NODE_ENV: 'production',
  PORT: String(PORT),
  DATABASE_URL: urlOf('DATABASE_URL', DEMO_DATABASE),
  SESSION_SECRET: randomBytes(32).toString('hex'),
  PAYMENT_PROVIDER: 'mock',
  HOLD_TTL_SECONDS: String(HOLD_SECONDS),
  SWEEP_INTERVAL_SECONDS: '1',
});

const keyboard = live && createInterface({ input: process.stdin, output: process.stdout });
let parts = 0;
let failures = 0;

async function part(title) {
  if (keyboard) await keyboard.question('\nEnter for the next part ');
  parts += 1;
  console.log(`\n${parts}. ${title}`);
}
const clock = new Intl.DateTimeFormat('en-GB', { timeStyle: 'medium' });
const timeOf = (iso) => `${clock.format(new Date(iso))}.${iso.slice(20, 23)}`;
const say = (text) => console.log(`   ${text}`);
function check(text, ok, otherwise = '') {
  if (!ok) failures += 1;
  console.log(`   ${ok ? '✓' : '✗ NOT TRUE:'} ${text}${ok || !otherwise ? '' : ` (${otherwise})`}`);
}

/** Starts the server as `npm start` does, and waits until it answers. */
async function startServer() {
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server/src/server.js', import.meta.url))], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  for (let tries = 0; tries < 50; tries += 1) {
    if (server.exitCode !== null) throw new Error(`The server did not start. Is port ${PORT} in use?`);
    const health = await fetch(`${SITE}/api/v1/health`).catch(() => null);
    if (health?.ok) return server;
    await sleep(200);
  }
  server.kill();
  throw new Error('The server did not start in 10 seconds.');
}

/** Sends requests as one person, like their browser does. */
async function logIn(email) {
  let cookie;
  const send = async (method, path, body) => {
    const response = await fetch(`${SITE}/api/v1${path}`, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, cookies: response.headers.getSetCookie(), body: await response.json() };
  };
  const answer = await send('POST', '/auth/login', { email, password: PASSWORD });
  if (answer.status !== 200) throw new Error(`${email} cannot log in: ${answer.status}`);
  cookie = answer.cookies.map((line) => line.split(';')[0]).join('; ');
  return {
    get: (path) => send('GET', path),
    post: (path, body) => send('POST', path, body),
  };
}

/** `[201, 409, 409]` → "1 × 201, 2 × 409 SEAT_UNAVAILABLE" */
function tally(answers) {
  const groups = Map.groupBy(answers, ({ status, body }) => [status, body.error?.code].filter(Boolean).join(' '));
  return [...groups].sort().map(([name, { length }]) => `${length} × ${name}`).join(', ');
}

async function demonstrate(db) {
  const people = await Promise.all(BUYER_EMAILS.slice(0, PEOPLE).map(logIn));
  const [admin, organizer] = await Promise.all([ADMIN, ORGANIZER].map(logIn));
  const startsAt = new Date(Date.now() + 14 * DAY).toISOString();
  const rows = [{ label: 'A', seats: SEATS, offset: 0 }];
  const layout = { version: 1, sections: [{ id: 'A', name: 'Hall', type: 'SEATED', price: 4000, rows }] };
  const draft = await organizer.post('/events', { title: 'Ten seats only', venue: 'Sala Mică, București', startsAt, layout });
  const { id: eventId } = draft.body.event;
  await organizer.post(`/events/${eventId}/publish`);

  /** How many seats of the event are in each state, as a visitor sees them. */
  const seatStates = async () => {
    const { seats } = (await people[0].get(`/events/${eventId}/seats`)).body;
    const count = (wanted) => seats.filter(({ state }) => state === wanted).length;
    return { free: count('FREE'), held: count('HELD') };
  };
  const hold = (person) => person.post(`/events/${eventId}/reservations`, { places: [{ sectionId: 'A', quantity: 1 }] });

  await part(`${PEOPLE} people want ${SEATS} seats in the same moment`);
  say(`${SITE}/events/${eventId}`);
  const answers = await Promise.all(people.map(hold));
  const heldAt = Date.now();
  say(`Answers: ${tally(answers)}`);
  const won = answers.filter(({ status }) => status === 201);
  const refused = answers.filter(({ status, body }) => status === 409 && body.error.code === 'INSUFFICIENT_CAPACITY');
  check(`${SEATS} got a seat and ${PEOPLE - SEATS} were refused`, won.length === SEATS && refused.length === PEOPLE - SEATS);
  const given = new Set(won.flatMap(({ body }) => body.reservation.seats.map(({ seatNumber }) => seatNumber)));
  check('no seat was given to two people', given.size === SEATS);
  const broken = await brokenInvariants(db);
  check('the rules for the whole database hold', broken.length === 0, JSON.stringify(broken));

  await part(`Nobody pays, so after ${HOLD_SECONDS} seconds the seats come back`);
  const before = await seatStates();
  say(`Now: ${before.held} in checkout, ${before.free} free`);
  await sleep(Math.max(0, heldAt + (HOLD_SECONDS + 2) * 1000 - Date.now()));
  const after = await seatStates();
  say(`Then: ${after.held} in checkout, ${after.free} free`);
  check('all seats are free again', after.free === SEATS);
  const late = await people[answers.indexOf(won[0])].post(`/reservations/${won[0].body.reservation.id}/confirm`);
  check('paying now is refused', late.status === 409 || late.status === 410, `${late.status}`);
  say(`Answer: ${late.status} ${late.body.error?.code}`);

  await part('The story of one ticket, from the audit log alone');
  const bought = await hold(people[0]);
  const { id } = bought.body.reservation;
  await people[0].post(`/reservations/${id}/confirm`);
  await people[0].post(`/reservations/${id}/cancel`);
  const { entries } = (await admin.get(`/reservations/${id}/history`)).body.history;
  for (const { occurredAt, actor, action, outcome } of entries) {
    say(`${timeOf(occurredAt)}  ${action.padEnd(22)} ${outcome.padEnd(8)} ${actor.name ?? actor.kind}`);
  }
  const story = [
    'HOLD_CREATED', 'PAYMENT_REQUESTED', 'PAYMENT_SUCCEEDED', 'RESERVATION_CONFIRMED', 'TICKET_ISSUED',
    'RESERVATION_CANCELLED', 'TICKET_CANCELLED', 'PAYMENT_REFUNDED',
  ];
  check('every step is there, in order', entries.map(({ action }) => action).join() === story.join());
  say(`As ${ADMIN}: ${SITE}/reservations/${id}/history`);

  await part('The application cannot change its own log');
  for (const sql of ["UPDATE audit_log SET outcome = 'REJECTED'", 'DELETE FROM audit_log', 'TRUNCATE audit_log']) {
    const answer = await db.query(sql).then(() => 'done', (error) => error.message);
    check(`${sql} → ${answer}`, /permission denied/.test(answer));
  }

  await part('The log and the data are compared');
  const { checked, problems } = await checkAudit(db);
  say(`${checked.entries} entries replayed: ${checked.reservation} reservations, ${checked.event} events, ${checked.user} accounts`);
  check('they agree', problems.length === 0, JSON.stringify(problems.slice(0, 3)));
  say('Now somebody makes a buyer an admin directly in the database, without the application:');
  const transaction = await db.transaction();
  try {
    await db.query(`UPDATE users SET role = 'ADMIN' WHERE email = '${BUYER_EMAILS[0]}'`, { transaction });
    const found = (await checkAudit(db, { transaction })).problems;
    for (const { kind, id: who, problem } of found) say(`  ${kind} ${who}: ${problem}`);
    check('the check finds it', found.length === 1);
  } finally {
    await transaction.rollback(); // only shown, not kept
  }
}

console.log('Making the demo database…');
await recreateDatabase(DEMO_DATABASE);
await withDatabase(urlOf('DATABASE_OWNER_URL', DEMO_DATABASE), createSchema);
const config = loadConfig();
const db = createSequelize(config.databaseUrl);
let server;
try {
  const added = await addDemoData({ sequelize: db, config, password: PASSWORD });
  server = await startServer();
  console.log(`${added.events} events and ${added.reservations} reservations are on ${SITE}`);
  console.log(`Accounts: ${DEMO_EMAILS.join(', ')}; password ${PASSWORD}`);
  await demonstrate(db);
  console.log(failures === 0 ? '\nEverything was as it should be.' : `\n${failures} of the checks were not true.`);
  if (keyboard) await keyboard.question(`\n${SITE} stays open until you press Enter `);
} finally {
  if (keyboard) keyboard.close();
  await db.close();
  server?.kill();
}
process.exitCode = failures === 0 ? 0 : 1;
