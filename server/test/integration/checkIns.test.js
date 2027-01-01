import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEntries, signUp } from '../helpers/accounts.js';
import { exec, expectPgError, openDatabase } from '../helpers/db.js';
import { makeEvent } from '../helpers/events.js';
import { anyPlaces, assertInvariants } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';

const API = '/api/v1';
let db;
let app;
let clock;
let organizer;
let other;
let admin;

beforeAll(async () => {
  db = openDatabase();
  ({ app, clock } = buildTestApp({ sequelize: db, env: { LOGIN_MAX_FAILURES: '1000' } }));
  [organizer, other, admin] = await Promise.all(
    ['ORGANIZER', 'ORGANIZER', 'ADMIN'].map((role) => signUp({ app, db, role })),
  );
});
afterAll(() => db.close());

const check = (user, event, code) => user.agent.post(`${API}/events/${event.id}/check-ins`).send({ code });
const act = (user, id, action) => user.agent.post(`${API}/reservations/${id}/${action}`);
const read = async (user, id) => (await user.agent.get(`${API}/reservations/${id}`)).body.reservation;
const refusal = (res) => [res.status, res.body.error?.code];
const last = async (id) => (await auditEntries(db, id)).at(-1);
async function hold(user, event, quantity = 1) {
  const res = await user.agent.post(`${API}/events/${event.id}/reservations`).send(anyPlaces(quantity));
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.reservation.id;
}
async function buy(user, event, quantity) {
  const res = await act(user, await hold(user, event, quantity), 'confirm');
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body.reservation;
}

describe('FR-C1: checking tickets at the entrance', () => {
  it('lets a ticket in once, and then says when it was used', async () => {
    const event = await makeEvent(organizer.agent);
    const ana = await signUp({ app, db, firstName: 'Ana', lastName: 'Pop' });
    const { id, seats } = await buy(ana, event, 2);
    const first = clock.now().toISOString();
    const ticket = { holder: 'Ana Pop', sectionName: 'Stalls', rowLabel: 'A', seatNumber: 1, checkedInAt: first };

    const res = await check(organizer, event, seats[0].code);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ticket });
    expect(await last(seats[0].ticketId)).toMatchObject({
      actor_id: organizer.id,
      action: 'TICKET_CHECKED_IN',
      outcome: 'SUCCESS',
      details: { seat: 'A-A-1' },
    });

    clock.advance(60);
    const again = await check(admin, event, seats[0].code);
    expect(refusal(again)).toEqual([409, 'TICKET_USED']);
    expect(again.body.error.details).toEqual([{ issue: 'VALID', ...ticket }]);
    expect(await last(seats[0].ticketId)).toMatchObject({ actor_id: admin.id, outcome: 'REJECTED', reason: 'TICKET_USED' });

    // The other ticket of the same reservation is still good.
    expect((await read(ana, id)).seats.map(({ checkedInAt }) => checkedInAt)).toEqual([first, null]);
    const { totals } = (await organizer.agent.get(`${API}/events/${event.id}/sales`)).body.sales;
    expect(totals).toMatchObject({ confirmed: 2, checkedIn: 1 });
    // By hand, the way it is printed.
    expect((await check(organizer, event, ` ${seats[1].code.toUpperCase().match(/.{4}/g).join(' ')}\n`)).status).toBe(201);
    await assertInvariants(db, event.id);
  });

  it('also works once the event has started', async () => {
    const event = await makeEvent(organizer.agent, { startsAt: new Date(clock.now().getTime() + 60_000).toISOString() });
    const { seats } = await buy(await signUp({ app, db }), event);
    clock.advance(120);
    expect((await check(organizer, event, seats[0].code)).status).toBe(201);
  });

  it('refuses cancelled tickets, and codes that are not a ticket for this event', async () => {
    const [event, elsewhere] = [await makeEvent(organizer.agent), await makeEvent(organizer.agent)];
    const user = await signUp({ app, db });
    const { id, seats } = await buy(user, event);
    expect(refusal(await check(organizer, elsewhere, seats[0].code))).toEqual([404, 'TICKET_UNKNOWN']);
    expect(await last(elsewhere.id)).toMatchObject({ action: 'TICKET_CHECKED_IN', outcome: 'REJECTED', reason: 'TICKET_UNKNOWN' });

    await act(user, id, 'cancel');
    const cancelled = await check(organizer, event, seats[0].code);
    expect(refusal(cancelled)).toEqual([409, 'TICKET_CANCELLED']);
    expect(cancelled.body.error.details[0]).toMatchObject({ issue: 'CANCELLED', seatNumber: 1, checkedInAt: null });

    // Any QR code may be shown at the door.
    for (const code of ['f'.repeat(32), 'https://example.com/?q=ș', '\0', 'x'.repeat(4296), `${seats[0].code}0`]) {
      expect(refusal(await check(organizer, event, code))).toEqual([404, 'TICKET_UNKNOWN']);
    }
    for (const code of ['', '  ', undefined, 5, 'x'.repeat(4297)]) {
      expect(refusal(await check(organizer, event, code))).toEqual([400, 'VALIDATION_ERROR']);
    }
  });

  it('does not know the tickets of a checkout that was not paid', async () => {
    const event = await makeEvent(organizer.agent);
    const id = await hold(await signUp({ app, db }), event);
    const [[{ code }]] = await db.query('SELECT code FROM tickets WHERE reservation_id = $id', { bind: { id } });
    expect(refusal(await check(organizer, event, code))).toEqual([404, 'TICKET_UNKNOWN']);
    await assertInvariants(db, event.id);
  });

  it('is for the organizer of the event and admins', async () => {
    const event = await makeEvent(organizer.agent);
    const draft = await makeEvent(organizer.agent, { publish: false });
    const user = await signUp({ app, db });
    const { id, seats: [{ code, ticketId }] } = await buy(user, event);
    expect(refusal(await check({ agent: request(app) }, event, code))).toEqual([401, 'UNAUTHENTICATED']);
    expect(refusal(await check(user, event, code))).toEqual([403, 'FORBIDDEN']);
    expect(refusal(await check(other, event, code))).toEqual([403, 'FORBIDDEN']);
    expect(await last(ticketId)).toMatchObject({ actor_id: other.id, outcome: 'REJECTED', reason: 'FORBIDDEN' });
    expect(refusal(await check(other, draft, code))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await check(admin, { id: randomUUID() }, code))).toEqual([404, 'NOT_FOUND']);
    expect((await read(user, id)).seats[0].checkedInAt).toBeNull();
    expect((await check(admin, event, code)).status).toBe(201);
  });
});

describe('FR-C2, INV-8: a used ticket cannot be given back', () => {
  it('neither by its owner nor by the organizer; only with the whole event', async () => {
    const event = await makeEvent(organizer.agent);
    const user = await signUp({ app, db });
    const { id, canCancel, seats } = await buy(user, event, 2);
    expect(canCancel).toBe(true);
    await check(organizer, event, seats[1].code);

    expect((await read(user, id)).canCancel).toBe(false);
    const [listed] = (await organizer.agent.get(`${API}/events/${event.id}/reservations`)).body.data;
    expect(listed).toMatchObject({ id, canCancel: false });
    expect(listed).not.toHaveProperty('used');
    for (const actor of [user, organizer, admin]) {
      expect(refusal(await act(actor, id, 'cancel'))).toEqual([409, 'INVALID_TRANSITION']);
    }
    expect(await read(user, id)).toMatchObject({ status: 'CONFIRMED', refund: null });

    expect((await organizer.agent.post(`${API}/events/${event.id}/cancel`)).status).toBe(200);
    expect((await read(user, id)).status).toBe('CANCELLED');
    expect(refusal(await check(organizer, event, seats[1].code))).toEqual([409, 'TICKET_CANCELLED']);
  });

  it('the database refuses half a check-in, and one of a ticket that was not issued', async () => {
    const event = await makeEvent(organizer.agent);
    const user = await signUp({ app, db });
    const mark = (id, columns) => exec(db, `UPDATE tickets SET ${columns} WHERE reservation_id = :id`, { id, by: user.id });
    const bought = await buy(user, event);
    await expectPgError(mark(bought.id, 'checked_in_at = now()'), '23514', /check_in_complete/);
    const held = await hold(user, event);
    await expectPgError(mark(held, 'checked_in_at = now(), checked_in_by = :by'), '23514', /needs_issued_ticket/);
  });
});
