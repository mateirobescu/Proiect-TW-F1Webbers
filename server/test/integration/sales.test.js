import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp } from '../helpers/accounts.js';
import { openDatabase, rows } from '../helpers/db.js';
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

const buyer = (account) => signUp({ app, db, ...account });
const sales = (user, id) => user.agent.get(`${API}/events/${id}/sales`);
const list = (user, id, query = {}) => user.agent.get(`${API}/events/${id}/reservations`).query(query);
const act = (user, id, action) => user.agent.post(`${API}/reservations/${id}/${action}`);
const refusal = (res) => [res.status, res.body.error?.code];
async function hold(user, event, ...places) {
  const body = { seatIds: [], places: places.flatMap((place) => place.places) };
  const res = await user.agent.post(`${API}/events/${event.id}/reservations`).send(body);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.reservation;
}

describe('FR-M3: sales of an event', () => {
  it('counts confirmed, held and free seats and the revenue, through every change', async () => {
    const event = await makeEvent(organizer.agent); // 8 seats at 50, 3 places at 30
    const [ana, dan] = await Promise.all([buyer(), buyer()]);
    const totals = async () => (await sales(organizer, event.id)).body.sales.totals;
    expect(await totals()).toEqual({ total: 11, confirmed: 0, held: 0, available: 11, checkedIn: 0, revenueCents: 0 });

    const bought = await hold(ana, event, anyPlaces(2), anyPlaces(1, 'P'));
    await act(ana, bought.id, 'confirm');
    await hold(dan, event, anyPlaces(3));

    const { body } = await sales(organizer, event.id);
    expect(body.sales).toEqual({
      event: { id: event.id, title: event.title, venue: event.venue, startsAt: event.startsAt, status: 'PUBLISHED' },
      totals: { total: 11, confirmed: 3, held: 3, available: 5, checkedIn: 0, revenueCents: 13000 },
      sections: [
        { id: 'A', name: 'Stalls', priceCents: 5000, total: 8, confirmed: 2, held: 3, available: 3, checkedIn: 0, revenueCents: 10000 },
        { id: 'P', name: 'Pit', priceCents: 3000, total: 3, confirmed: 1, held: 0, available: 2, checkedIn: 0, revenueCents: 3000 },
      ],
    });
    // The numbers are those of the stored tickets, and of what was really paid.
    const [stored] = await rows(
      db,
      `SELECT (SELECT count(*)::int FROM tickets WHERE event_id = :id AND status = 'VALID') AS confirmed,
              (SELECT sum(p.amount_cents)::int FROM payments p JOIN reservations r ON r.id = p.reservation_id
                WHERE r.event_id = :id AND p.status = 'SUCCEEDED') AS paid`,
      { id: event.id },
    );
    expect(stored).toEqual({ confirmed: 3, paid: 13000 });

    // A hold that ran out counts as free at once, although no sweeper ran.
    clock.advance(300);
    expect(await totals()).toMatchObject({ confirmed: 3, held: 0, available: 8 });
    await act(ana, bought.id, 'cancel');
    expect(await totals()).toEqual({ total: 11, confirmed: 0, held: 0, available: 11, checkedIn: 0, revenueCents: 0 });
    await assertInvariants(db, event.id);
  });

  it('a draft has seats but no sales', async () => {
    const draft = await makeEvent(organizer.agent, { publish: false });
    const { body } = await sales(organizer, draft.id);
    expect(body.sales.event.status).toBe('DRAFT');
    expect(body.sales.totals).toMatchObject({ total: 11, confirmed: 0, available: 11 });
    expect((await list(organizer, draft.id)).body).toEqual({ data: [], page: 1, pageSize: 20, total: 0 });
  });
});

describe('FR-M2: reservations of an event', () => {
  it('lists buyers and seats, without ticket codes, and filters, searches, sorts and pages', async () => {
    const [event, elsewhere] = [await makeEvent(organizer.agent), await makeEvent(organizer.agent)];
    const [ana, dan] = await Promise.all([
      buyer({ firstName: 'Ana', lastName: 'Pop_a' }),
      buyer({ firstName: 'Dan', lastName: 'Rus' }),
    ]);
    const late = await hold(dan, event, anyPlaces(1));
    clock.advance(300); // runs out, not swept
    const bought = await hold(ana, event, anyPlaces(2), anyPlaces(1, 'P'));
    const code = (await act(ana, bought.id, 'confirm')).body.reservation.seats[0].code;
    clock.advance(1);
    const open = await hold(dan, event, anyPlaces(1, 'P'));
    clock.advance(1);
    const dropped = await hold(ana, event, anyPlaces(1));
    await act(ana, dropped.id, 'cancel');
    await hold(ana, elsewhere, anyPlaces(1));

    const ids = async (query) => (await list(organizer, event.id, query)).body.data.map(({ id }) => id);
    expect(await ids()).toEqual([dropped.id, open.id, bought.id, late.id]);
    expect(await ids({ status: 'EXPIRED' })).toEqual([late.id]);
    expect(await ids({ status: 'HELD' })).toEqual([open.id]);
    expect(await ids({ status: 'CONFIRMED' })).toEqual([bought.id]);
    expect(await ids({ status: 'CANCELLED' })).toEqual([dropped.id]);
    expect(await ids({ q: 'ana pop_' })).toEqual([dropped.id, bought.id]);
    expect(await ids({ q: dan.email.toUpperCase(), status: 'HELD' })).toEqual([open.id]);
    expect(await ids({ q: 'ana%pop' })).toEqual([]);
    expect((await ids({ sort: 'totalCents', order: 'desc' }))[0]).toBe(bought.id);
    const second = (await list(organizer, event.id, { pageSize: 3, page: 2 })).body;
    expect(second).toMatchObject({ page: 2, pageSize: 3, total: 4, data: [{ id: late.id }] });

    const res = await list(organizer, event.id, { status: 'CONFIRMED' });
    expect(res.body.data).toEqual([
      {
        id: bought.id,
        status: 'CONFIRMED',
        totalCents: 13000,
        createdAt: bought.createdAt,
        buyer: { name: 'Ana Pop_a', email: ana.email },
        canCancel: true,
        seats: [
          { sectionName: 'Stalls', rowLabel: 'A', seatNumber: 1 },
          { sectionName: 'Stalls', rowLabel: 'A', seatNumber: 2 },
          { sectionName: 'Pit', rowLabel: '', seatNumber: 1 },
        ],
      },
    ]);
    expect(res.text).not.toContain(code);
  });

  it('canCancel says what the organizer can really do', async () => {
    const startsAt = new Date(clock.now().getTime() + 100_000).toISOString();
    const event = await makeEvent(organizer.agent, { startsAt });
    const [ana, dan] = await Promise.all([buyer(), buyer()]);
    const kept = await hold(ana, event, anyPlaces(1));
    await act(ana, kept.id, 'confirm');
    const removed = await hold(dan, event, anyPlaces(1));
    await act(dan, removed.id, 'confirm');
    const can = async (id) =>
      (await list(organizer, event.id)).body.data.find((reservation) => reservation.id === id).canCancel;

    // Too late for the buyer, but not for the organizer.
    expect(refusal(await act(dan, removed.id, 'cancel'))).toEqual([409, 'CANCELLATION_CLOSED']);
    expect(await can(removed.id)).toBe(true);
    const cancelled = await act(organizer, removed.id, 'cancel');
    expect(cancelled.body.reservation).toMatchObject({ status: 'CANCELLED', refund: 'DONE' });
    expect(await can(removed.id)).toBe(false);

    clock.advance(100);
    expect(await can(kept.id)).toBe(false);
    expect(refusal(await act(organizer, kept.id, 'cancel'))).toEqual([409, 'INVALID_TRANSITION']);
    expect((await sales(organizer, event.id)).body.sales).toMatchObject({
      event: { status: 'CLOSED' },
      totals: { confirmed: 1, revenueCents: 5000 },
    });
  });

  it.each([{ status: 'NOPE' }, { sort: 'email' }, { pageSize: 1000 }, { q: '\0' }, { nope: 1 }])(
    'refuses the invalid query %j',
    async (query) => {
      const event = await makeEvent(organizer.agent);
      expect(refusal(await list(organizer, event.id, query))).toEqual([400, 'VALIDATION_ERROR']);
    },
  );
});

it('FR-M2, FR-M3: only the organizer of the event and admins see sales and reservations', async () => {
  const event = await makeEvent(organizer.agent);
  const draft = await makeEvent(organizer.agent, { publish: false });
  const attendee = await buyer();
  for (const read of [sales, list]) {
    for (const user of [organizer, admin]) expect((await read(user, event.id)).status).toBe(200);
    expect(refusal(await read(other, event.id))).toEqual([403, 'FORBIDDEN']);
    expect(refusal(await read(attendee, event.id))).toEqual([403, 'FORBIDDEN']);
    expect(refusal(await read({ agent: request(app) }, event.id))).toEqual([401, 'UNAUTHENTICATED']);
    expect(refusal(await read(other, draft.id))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await read(admin, randomUUID()))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await read(admin, 'nope'))).toEqual([400, 'VALIDATION_ERROR']);
  }
});
