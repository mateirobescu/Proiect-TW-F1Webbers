// The demo data, and the check that compares the audit log with the stored data
// (npm run audit:check). Both are about a whole database, so they have their own.
import { AUDIT_ACTIONS } from '@f1/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_TEST_DATABASE, createSchema, recreateDatabase, urlOf, withDatabase } from '../../../load/database.js';
import { addDemoData } from '../../src/cli/demoData.js';
import { createSequelize } from '../../src/db/sequelize.js';
import { checkAudit } from '../../src/services/auditCheck.js';
import { PASSWORD, newAccount } from '../helpers/accounts.js';
import { exec, rows } from '../helpers/db.js';
import { newEvent } from '../helpers/events.js';
import { brokenInvariants } from '../helpers/invariants.js';
import { anyPlaces } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';

/** As the API, which may not change the log. */
let db;
/** As the owner of the tables, who may. */
let owner;
let app;
let added;

beforeAll(async () => {
  await recreateDatabase(DEMO_TEST_DATABASE);
  const ownerUrl = urlOf('DATABASE_OWNER_URL', DEMO_TEST_DATABASE);
  await withDatabase(ownerUrl, createSchema);
  owner = createSequelize(ownerUrl);
  db = createSequelize(urlOf('DATABASE_URL', DEMO_TEST_DATABASE));
  app = buildTestApp({ sequelize: db });
  // Short limits, as somebody may have them in .env to try things out.
  const config = { ...app.config, holdTtlSeconds: 5, maxSeatsPerReservation: 2, maxActiveHolds: 1 };
  added = await addDemoData({ sequelize: db, config, password: PASSWORD, now: app.clock.now() });
}, 60_000);
afterEach(() => vi.restoreAllMocks());
afterAll(() => Promise.all([db?.close(), owner?.close()]));

const problems = async (options) => (await checkAudit(db, options)).problems;
const tally = async (sql) => Object.fromEntries((await rows(db, sql)).map(({ key, count }) => [key, count]));

describe('demo data', () => {
  it('has 50 events and 200 reservations, in every state', async () => {
    expect(added).toEqual({ events: 50, reservations: 200 });
    expect(await tally('SELECT status AS key, count(*)::int AS count FROM reservations GROUP BY 1')).toEqual({
      CONFIRMED: expect.any(Number),
      CANCELLED: expect.any(Number),
      EXPIRED: expect.any(Number),
      HELD: 8,
    });
    expect(
      await tally(`SELECT CASE WHEN status = 'PUBLISHED' AND starts_at <= '${app.clock.now().toISOString()}' THEN 'OVER'
                               ELSE status END AS key, count(*)::int AS count FROM events GROUP BY 1`),
    ).toEqual({ PUBLISHED: 37, OVER: 8, CANCELLED: 2, DRAFT: 3 });
    expect(await tally('SELECT role AS key, count(*)::int AS count FROM users GROUP BY 1')).toEqual({
      ADMIN: 1,
      ORGANIZER: 3,
      ATTENDEE: 41,
    });
  });

  it('obeys the invariants, and its log is complete and in the order of time', async () => {
    expect(await brokenInvariants(db)).toEqual([]);
    const { checked, problems: found } = await checkAudit(db);
    expect(found).toEqual([]);
    expect(checked).toMatchObject({ reservation: 200, event: 50, user: 45 });
    expect(
      await rows(
        db,
        `SELECT id FROM (SELECT id, occurred_at, lag(occurred_at) OVER (ORDER BY id) AS earlier FROM audit_log) e
          WHERE occurred_at < earlier`,
      ),
    ).toEqual([]);
  });

  it('a second run adds nothing', async () => {
    const before = await checkAudit(db);
    const again = { sequelize: db, config: app.config, password: PASSWORD, now: app.clock.now() };
    expect(await addDemoData(again)).toEqual({ events: 0, reservations: 0 });
    expect(await checkAudit(db)).toEqual(before);
  });
});

/** Does something, looks at what the check finds, and undoes it. */
async function findAfter(connection, sql) {
  const transaction = await connection.transaction();
  try {
    const [, changed] = await connection.query(sql, { transaction });
    expect(changed.rowCount ?? changed).toBeGreaterThan(0);
    return (await checkAudit(connection, { transaction })).problems.map(({ kind, problem }) => `${kind}: ${problem}`);
  } finally {
    await transaction.rollback();
  }
}
const one = (status, table = 'reservations') =>
  `(SELECT id FROM ${table} WHERE status = '${status}' ORDER BY id LIMIT 1)`;
const entry = (action, outcome = 'SUCCESS') =>
  `(SELECT id FROM audit_log WHERE action = '${action}' AND outcome = '${outcome}' ORDER BY id LIMIT 1)`;

describe('the check finds data that changed without an entry', () => {
  it.each([
    ['a cancelled reservation', `UPDATE reservations SET status = 'CANCELLED', cancelled_at = now() WHERE id = ${one('CONFIRMED')}`, /^reservation: status is CANCELLED, but the log says CONFIRMED/],
    ['a checkout that ran out', `UPDATE reservations SET status = 'EXPIRED' WHERE id = ${one('HELD')}`, /^reservation: status is EXPIRED, but the log says HELD/],
    ['a lower total', `UPDATE reservations SET total_cents = 1 WHERE id = ${one('CONFIRMED')}`, /^reservation: totalCents is 1, but/],
    ['another person who cancelled', `UPDATE reservations SET cancelled_by = (SELECT id FROM users WHERE role = 'ADMIN') WHERE id = ${one('CANCELLED')}`, /^reservation: cancelledBy is/],
    ['a ticket made unused again', 'UPDATE tickets SET checked_in_at = NULL, checked_in_by = NULL WHERE id = (SELECT id FROM tickets WHERE checked_in_at IS NOT NULL LIMIT 1)', /^reservation: ticket .*usedBy is null, but/],
    ['a deleted ticket', `DELETE FROM tickets WHERE id = ${one('VALID', 'tickets')}`, /^reservation: seats are .* but the log says/],
    ['another seat', `UPDATE tickets SET seat_id = (SELECT s.id FROM seats s WHERE s.event_id = tickets.event_id AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.seat_id = s.id) LIMIT 1) WHERE id = (SELECT t.id FROM tickets t JOIN events e ON e.id = t.event_id WHERE e.title = 'Rock night' AND t.status = 'VALID' LIMIT 1)`, /^reservation: seats are/],
    ['a payment marked as paid back', `UPDATE payments SET status = 'REFUNDED' WHERE id = ${one('SUCCEEDED', 'payments')}`, /^reservation: payment .*status is REFUNDED, but/],
    ['a changed amount', `UPDATE payments SET amount_cents = 5 WHERE id = ${one('SUCCEEDED', 'payments')}`, /^reservation: payment .*amountCents is 5, but/],
    ['an event that was moved', `UPDATE events SET starts_at = starts_at + interval '1 hour' WHERE id = ${one('PUBLISHED', 'events')}`, /^event: startsAt is/],
    ['an event that changed hands', `UPDATE events SET organizer_id = (SELECT id FROM users WHERE role = 'ADMIN') WHERE id = ${one('PUBLISHED', 'events')}`, /^event: organizerId is/],
    ['a removed seat', 'DELETE FROM seats WHERE id = (SELECT s.id FROM seats s WHERE NOT EXISTS (SELECT 1 FROM tickets t WHERE t.seat_id = s.id) LIMIT 1)', /^event: seats is/],
    ['a new admin', "UPDATE users SET role = 'ADMIN' WHERE email = 'buyer01@example.com'", /^user: role is ADMIN, but the log says ATTENDEE/],
    ['sign-up that was closed', 'UPDATE settings SET registration_open = false', /^setting: registrationOpen is false, but the log says true/],
    ['a blocked account', "UPDATE users SET is_active = false WHERE email = 'buyer01@example.com'", /^user: isActive is false, but/],
  ])('%s', async (_name, sql, expected) => {
    expect(await findAfter(db, sql)).toContainEqual(expect.stringMatching(expected));
  });
});

describe('the check finds a log that was tampered with', () => {
  it.each([
    ...['HOLD_CREATED', 'RESERVATION_CONFIRMED', 'TICKET_ISSUED', 'EVENT_PUBLISHED', 'USER_REGISTERED'].map((action) => [
      `a removed entry: ${action}`,
      `DELETE FROM audit_log WHERE id = ${entry(action)}`,
      /./,
    ]),
    ['somebody else as the buyer', `UPDATE audit_log SET actor_id = (SELECT id FROM users WHERE role = 'ADMIN') WHERE id = ${entry('HOLD_CREATED')}`, /^reservation: userId is/],
    ['a success turned into a refusal', `UPDATE audit_log SET outcome = 'REJECTED' WHERE id = ${entry('TICKET_CHECKED_IN')}`, /^reservation: ticket .*usedBy is/],
    ['another price', `UPDATE audit_log SET details = details || '{"totalCents": 1}' WHERE id = ${entry('HOLD_CREATED')}`, /^reservation: totalCents is .* but the log says 1$/],
    ['another order', `UPDATE audit_log SET details = details || '{"before": "EXPIRED"}' WHERE id = ${entry('RESERVATION_CONFIRMED')}`, /^reservation: its entries do not follow/],
  ])('%s', async (_name, sql, expected) => {
    expect(await findAfter(owner, sql)).toContainEqual(expect.stringMatching(expected));
  });

  // The API may add entries, only not change them, so this needs no owner.
  it.each(['TICKET_CHECKED_IN', 'HOLD_CREATED', 'PAYMENT_SUCCEEDED', 'EVENT_PUBLISHED', 'USER_ROLE_CHANGED'])(
    'an invented entry: %s a second time',
    async (action) => {
      const columns = 'actor_type, actor_id, action, target_type, target_id, event_id, reservation_id, outcome, details';
      const invented = `INSERT INTO audit_log (${columns}) SELECT ${columns} FROM audit_log WHERE id = ${entry(action)}`;
      expect(await findAfter(db, invented)).toContainEqual(expect.stringContaining('do not follow from each other'));
    },
  );

  it('not found: a reservation that was removed together with all its entries (ADR 0002)', async () => {
    const hold = one('EXPIRED');
    const found = await findAfter(
      owner,
      `WITH r AS (SELECT id FROM reservations WHERE id = ${hold}),
            t AS (DELETE FROM tickets WHERE reservation_id IN (SELECT id FROM r)),
            l AS (DELETE FROM audit_log WHERE reservation_id IN (SELECT id FROM r))
       DELETE FROM reservations WHERE id IN (SELECT id FROM r)`,
    );
    expect(found).toEqual([]);
  });
});

/** Every action of FR-U1 once, through the services. Mirrors AUD-1. */
async function doEverything() {
  const { clock, payments, services } = app;
  const { auth, checkIns, events, reservations, settings, users } = services;
  const byEmail = (email) => db.models.User.findOne({ where: { email } });
  const register = async () => {
    const account = newAccount();
    await auth.register({}, account);
    return { actor: await byEmail(account.email) };
  };
  const admin = { actor: await byEmail('admin@example.com') };
  const organizer = { actor: await byEmail('organizer@example.com') };

  const buyer = await register();
  const changed = await register();
  for (const change of [{ role: 'ORGANIZER' }, { isActive: false }, { isActive: true }]) {
    await users.update(admin, changed.actor.id, change);
  }

  for (const registrationOpen of [false, true]) await settings.update(admin, { registrationOpen });

  await events.remove(organizer, (await events.create(organizer, newEvent())).id);
  const { id: eventId } = await events.create(organizer, newEvent());
  await events.update(organizer, eventId, { venue: 'Elsewhere' });
  await events.publish(organizer, eventId);

  const hold = async () => (await reservations.hold(buyer, eventId, anyPlaces(2))).reservation.id;
  await hold();
  clock.advance(300);
  await reservations.sweep();
  const returned = await hold();
  payments.next('DECLINE');
  await reservations.confirm(buyer, returned).catch(() => {});
  await reservations.confirm(buyer, returned);
  await reservations.cancel(buyer, returned);
  const { seats } = await reservations.confirm(buyer, await hold());
  await checkIns.checkIn(organizer, eventId, seats[0].code);
  await events.cancel(organizer, eventId);
  await reservations.sweep();
}

describe('the check finds code that forgets to write an entry', () => {
  /** Lets the service believe that it wrote the entries of one action. @returns {() => number} How many it lost. */
  function lose(action) {
    const { AuditEntry } = db.models;
    const { create, bulkCreate } = AuditEntry;
    let lost = 0;
    const kept = (row) => {
      if (row.action !== action) return true;
      lost += 1;
      return false;
    };
    vi.spyOn(AuditEntry, 'create').mockImplementation(async (row, options) =>
      kept(row) ? create.call(AuditEntry, row, options) : undefined,
    );
    vi.spyOn(AuditEntry, 'bulkCreate').mockImplementation((all, options) =>
      bulkCreate.call(AuditEntry, all.filter(kept), options),
    );
    return () => lost;
  }

  // All other data is new in each test. There is only one row of settings, so give it a fresh start.
  afterEach(() => exec(owner, "DELETE FROM audit_log WHERE target_type = 'setting'"));

  it('control: nothing is forgotten, nothing is found', async () => {
    const before = await problems();
    const lost = lose('NO_SUCH_ACTION');
    await doEverything();
    expect(lost()).toBe(0);
    expect(await problems()).toEqual(before);
  });

  it.each(AUDIT_ACTIONS)('%s', async (action) => {
    const before = await problems();
    const lost = lose(action);
    await doEverything();
    expect(lost()).toBeGreaterThan(0);
    expect((await problems()).length).toBeGreaterThan(before.length);
  });
});
