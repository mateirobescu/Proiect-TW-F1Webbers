import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp } from '../helpers/accounts.js';
import { openDatabase, rows } from '../helpers/db.js';
import { makeEvent } from '../helpers/events.js';
import { anyPlaces } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';

const API = '/api/v1';
let db;
let app;
let clock;
let services;
let organizer;
let admin;

beforeAll(async () => {
  db = openDatabase();
  ({ app, clock, services } = buildTestApp({ sequelize: db }));
  [organizer, admin] = await Promise.all(['ORGANIZER', 'ADMIN'].map((role) => signUp({ app, db, role })));
});
afterAll(() => db.close());

const newUser = () => signUp({ app, db });
const list = async (user, query = {}) => {
  const res = await user.agent.get(`${API}/tickets`).query(query);
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body;
};
const read = (user, id) => user.agent.get(`${API}/tickets/${id}`);
const refusal = (res) => [res.status, res.body.error?.code];

async function hold(user, event, body = anyPlaces(1)) {
  const res = await user.agent.post(`${API}/events/${event.id}/reservations`).send(body);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.reservation;
}
async function act(user, id, action) {
  const res = await user.agent.post(`${API}/reservations/${id}/${action}`);
  if (res.status !== 200) throw new Error(JSON.stringify(res.body));
  return res.body.reservation;
}
const buy = async (user, event, body) => act(user, (await hold(user, event, body)).id, 'confirm');
const ticketIds = (reservation) => reservation.seats.map(({ ticketId }) => ticketId);

describe('who may see tickets (INV-6, FR-T2)', () => {
  it('guests get 401', async () => {
    const guest = { agent: request(app) };
    expect(refusal(await guest.agent.get(`${API}/tickets`))).toEqual([401, 'UNAUTHENTICATED']);
    expect(refusal(await read(guest, randomUUID()))).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('nobody but the owner: not in a list, and 404 for the ticket itself, as if it did not exist', async () => {
    const [owner, stranger] = await Promise.all([newUser(), newUser()]);
    const event = await makeEvent(organizer.agent);
    const [id] = ticketIds(await buy(owner, event));
    const missing = (await read(stranger, randomUUID())).body.error.message;
    // The organizer and admins see sales and history, but never a code (FR-M2).
    for (const other of [stranger, organizer, admin]) {
      const res = await read(other, id);
      expect(refusal(res)).toEqual([404, 'NOT_FOUND']);
      expect(res.body.error.message).toBe(missing);
      expect((await list(other, { pageSize: 100 })).data.map((ticket) => ticket.id)).not.toContain(id);
    }
    expect((await read(owner, id)).status).toBe(200);
  });
});

describe('FR-T1: what counts as a ticket', () => {
  it('seats in a checkout are not listed, cannot be opened, and show no code', async () => {
    const user = await newUser();
    const event = await makeEvent(organizer.agent);
    const open = await hold(user, event, anyPlaces(2));
    const noTickets = async () => {
      expect(await list(user)).toMatchObject({ data: [], total: 0 });
      for (const id of ticketIds(open)) expect(refusal(await read(user, id))).toEqual([404, 'NOT_FOUND']);
    };
    await noTickets();
    expect(open.seats.map(({ code }) => code)).toEqual([null, null]);
    clock.advance(300); // ran out
    await noTickets();
  });

  it('a checkout cancelled before paying never gave a ticket, though its rows are CANCELLED', async () => {
    const user = await newUser();
    const { id, ...checkout } = await hold(user, await makeEvent(organizer.agent));
    await act(user, id, 'cancel');
    expect(await rows(db, 'SELECT status FROM tickets WHERE reservation_id = :id', { id })).toEqual([
      { status: 'CANCELLED' },
    ]);
    expect(await list(user)).toMatchObject({ data: [], total: 0 });
    expect(await list(user, { status: 'CANCELLED' })).toMatchObject({ data: [], total: 0 });
    expect(refusal(await read(user, checkout.seats[0].ticketId))).toEqual([404, 'NOT_FOUND']);
  });

  it('a valid ticket: seat, event, and the code only on the ticket itself', async () => {
    const user = await newUser();
    const event = await makeEvent(organizer.agent);
    const reservation = await buy(user, event, anyPlaces(1, 'P'));
    const [seat] = reservation.seats;
    const expected = {
      id: seat.ticketId,
      reservationId: reservation.id,
      status: 'VALID',
      sectionName: 'Pit',
      rowLabel: '',
      seatNumber: 1,
      priceCents: 3000,
      checkedInAt: null,
      event: {
        id: event.id,
        title: event.title,
        venue: event.venue,
        startsAt: event.startsAt,
        status: 'PUBLISHED',
      },
    };
    expect(await list(user)).toEqual({ data: [expected], page: 1, pageSize: 20, total: 1 });
    expect((await read(user, seat.ticketId)).body).toEqual({ ticket: { ...expected, code: seat.code } });
  });

  it('a returned ticket stays listed, without its code', async () => {
    const user = await newUser();
    const reservation = await buy(user, await makeEvent(organizer.agent));
    await act(user, reservation.id, 'cancel');
    const [id] = ticketIds(reservation);
    expect((await list(user)).data).toMatchObject([{ id, status: 'CANCELLED' }]);
    expect((await read(user, id)).body.ticket).toMatchObject({ status: 'CANCELLED', code: null });
  });

  it('a cancelled event and a used ticket show as such', async () => {
    const user = await newUser();
    const [cancelled, visited] = [await makeEvent(organizer.agent), await makeEvent(organizer.agent)];
    const [lost] = ticketIds(await buy(user, cancelled));
    const { ticketId: used, code } = (await buy(user, visited)).seats[0];
    await organizer.agent.post(`${API}/events/${cancelled.id}/cancel`).expect(200);
    await organizer.agent.post(`${API}/events/${visited.id}/check-ins`).send({ code }).expect(201);
    expect((await read(user, lost)).body.ticket).toMatchObject({ status: 'CANCELLED', event: { status: 'CANCELLED' } });
    expect((await read(user, used)).body.ticket).toMatchObject({
      status: 'VALID',
      checkedInAt: clock.now().toISOString(),
    });
    // Pays the cancelled ticket back. Other test files count what the sweeper finds in this database.
    expect((await services.reservations.sweep()).failed).toBe(0);
  });
});

describe('FR-T1: filters, order and pages', () => {
  it('by status and event name, sorted by date, in pages', async () => {
    const user = await newUser();
    const jazz = await makeEvent(organizer.agent, { title: 'Jazz 100%', startsAt: '2027-03-01T17:00:00.000Z' });
    const rock = await makeEvent(organizer.agent, { title: 'Rock night', startsAt: '2027-04-01T17:00:00.000Z' });
    // Row B is bought first, to see that the order comes from the seats.
    const { body } = await request(app).get(`${API}/events/${jazz.id}/seats`);
    const rowB = body.seats.filter(({ rowLabel }) => rowLabel === 'B').slice(0, 2);
    await buy(user, jazz, { seatIds: rowB.map(({ id }) => id), places: [] });
    await buy(user, jazz, anyPlaces(1));
    await act(user, (await buy(user, rock)).id, 'cancel');

    const names = async (query) =>
      (await list(user, query)).data.map((t) => `${t.event.title.split(' ')[0]} ${t.rowLabel}${t.seatNumber}`);
    expect(await names({})).toEqual(['Rock A1', 'Jazz A1', 'Jazz B1', 'Jazz B2']);
    expect(await names({ order: 'asc' })).toEqual(['Jazz A1', 'Jazz B1', 'Jazz B2', 'Rock A1']);
    expect(await names({ status: 'VALID' })).toEqual(['Jazz A1', 'Jazz B1', 'Jazz B2']);
    expect(await names({ status: 'CANCELLED' })).toEqual(['Rock A1']);
    expect(await names({ q: 'ROCK' })).toEqual(['Rock A1']);
    expect(await names({ q: '100%' })).toHaveLength(3);
    expect(await names({ q: '%night' })).toEqual([]); // not a wildcard
    expect(await names({ q: 'rock', status: 'VALID' })).toEqual([]);

    expect(await names({ pageSize: 3, page: 2 })).toEqual(['Jazz B2']);
    expect(await list(user, { pageSize: 3, page: 2 })).toMatchObject({ page: 2, pageSize: 3, total: 4 });
    expect(await list(user, { page: 9 })).toMatchObject({ data: [], total: 4 });
  });

  it.each([
    ['status', 'HELD'], // a checkout is never a ticket, not even on request
    ['sort', 'code'],
    ['pageSize', '101'],
    ['owner', 'someone'],
  ])('refuses %s=%s', async (name, value) => {
    const user = await newUser();
    expect(refusal(await user.agent.get(`${API}/tickets`).query({ [name]: value }))).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('refuses an id that is none', async () => {
    expect(refusal(await read(await newUser(), 'abc'))).toEqual([400, 'VALIDATION_ERROR']);
  });
});
