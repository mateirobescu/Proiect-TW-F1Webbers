import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp } from '../helpers/accounts.js';
import { createReservation, exec, openDatabase, rows } from '../helpers/db.js';
import { makeEvent, tinyLayout } from '../helpers/events.js';
import { buildTestApp } from '../helpers/testApp.js';

const API = '/api/v1';
const tag = randomUUID().slice(0, 8);
let db;
let app;
let organizer;
let admin;
const events = {};

const layoutOf = (price, seats) => {
  const layout = tinyLayout();
  layout.sections = [{ ...layout.sections[0], price, rows: [{ label: 'A', seats, offset: 0 }] }];
  return layout;
};

beforeAll(async () => {
  db = openDatabase();
  const built = buildTestApp({ sequelize: db });
  ({ app } = built);
  organizer = await signUp({ app, db, role: 'ORGANIZER' });
  admin = await signUp({ app, db, role: 'ADMIN' });
  const other = await signUp({ app, db, role: 'ORGANIZER' });

  const make = async (name, agent, options) => {
    events[name] = await makeEvent(agent, { title: `${name} ${tag}`, ...options });
  };
  await make('march', organizer.agent, {
    startsAt: '2027-03-01T17:00:00Z', venue: `Cluj ${tag}`, layout: layoutOf(9000, 2),
  });
  await make('april', organizer.agent, {
    startsAt: '2027-04-01T17:00:00Z', venue: `Iași ${tag}`, layout: layoutOf(1000, 10),
  });
  await make('may', other.agent, {
    startsAt: '2027-05-01T17:00:00Z', venue: `Cluj ${tag}`, layout: layoutOf(5000, 5),
  });
  await make('draft', organizer.agent, { publish: false });
  await make('cancelled', organizer.agent);
  await organizer.agent.post(`${API}/events/${events.cancelled.id}/cancel`);
  await make('past', organizer.agent);
  await exec(db, `UPDATE events SET starts_at = '2027-01-01' WHERE id = :id`, { id: events.past.id });

  // March is sold out.
  const seats = await rows(db, 'SELECT id FROM seats WHERE event_id = :id', { id: events.march.id });
  await createReservation(db, {
    userId: organizer.id, eventId: events.march.id, seatIds: seats.map((seat) => seat.id), status: 'CONFIRMED',
  });
});

afterAll(() => db.close());

const list = (query) => request(app).get(`${API}/events`).query(query);
const names = (res) => res.body.data.map((event) => event.title.split(' ')[0]);

describe('FR-B1: GET /events', () => {
  it('shows only published events that have not started', async () => {
    const res = await list({ q: tag });
    expect(res.status).toBe(200);
    expect(names(res)).toEqual(['march', 'april', 'may']);
    expect(res.body).toMatchObject({ page: 1, pageSize: 20, total: 3 });
    expect(res.body.data[1]).toEqual({
      id: events.april.id,
      title: `april ${tag}`,
      venue: `Iași ${tag}`,
      startsAt: '2027-04-01T17:00:00.000Z',
      status: 'PUBLISHED',
      totalSeats: 10,
      availableSeats: 10,
      minPriceCents: 1000,
      maxPriceCents: 1000,
    });
  });

  it.each([
    ['title, any case', { q: `APRIL ${tag}` }, ['april']],
    ['venue', { venue: `cluj ${tag}` }, ['march', 'may']],
    ['from', { from: '2027-04-01T17:00:00Z' }, ['april', 'may']],
    ['to, exclusive', { to: '2027-04-01T17:00:00Z' }, ['march']],
    ['from and to with an offset', { from: '2027-04-01T00:00:00+03:00', to: '2027-04-02T00:00:00+03:00' }, ['april']],
    ['only available', { availableOnly: 'true' }, ['april', 'may']],
    ['all together', { venue: 'cluj', from: '2027-02-01T00:00:00Z', availableOnly: 'true' }, ['may']],
  ])('filters by %s', async (_name, query, expected) => {
    expect(names(await list({ q: tag, ...query }))).toEqual(expected);
  });

  it.each([
    [{ sort: 'startsAt', order: 'desc' }, ['may', 'april', 'march']],
    [{ sort: 'price' }, ['april', 'may', 'march']],
    [{ sort: 'price', order: 'desc' }, ['march', 'may', 'april']],
    [{ sort: 'availability', order: 'desc' }, ['april', 'may', 'march']],
  ])('sorts by %j', async (query, expected) => {
    expect(names(await list({ q: tag, ...query }))).toEqual(expected);
  });

  it('pages without gaps; a page past the end is empty', async () => {
    const pages = await Promise.all([1, 2, 3].map((page) => list({ q: tag, page, pageSize: 2 })));
    expect(pages.map(names)).toEqual([['march', 'april'], ['may'], []]);
    expect(pages[2].body.total).toBe(3);
  });

  it('takes wildcards literally', async () => {
    expect((await list({ q: `%${tag}` })).body.total).toBe(0);
  });

  it.each([
    { sort: 'title' },
    { from: 'yesterday' },
    { from: '2027-04-01' },
    { from: '2027-05-01T00:00:00Z', to: '2027-04-01T00:00:00Z' },
    { availableOnly: 'maybe' },
    { pageSize: 101 },
    { q: '\0' },
    { status: 'DRAFT' },
  ])('refuses the invalid query %j', async (query) => {
    const res = await list(query);
    expect(res.status).toBe(400);
    expect(res.body.error.details.length).toBeGreaterThan(0);
  });
});

describe('GET /organizer/events', () => {
  const managed = (agent, query) => agent.get(`${API}/organizer/events`).query({ q: tag, ...query });

  it('lists own events in every status; an admin sees all', async () => {
    expect(names(await managed(organizer.agent, { sort: 'title', order: 'asc' }))).toEqual([
      'april', 'cancelled', 'draft', 'march', 'past',
    ]);
    expect((await managed(admin.agent)).body.total).toBe(6);
  });

  it.each([['DRAFT', ['draft']], ['CLOSED', ['past']], ['CANCELLED', ['cancelled']], ['PUBLISHED', ['april', 'march']]])(
    'filters by %s',
    async (status, expected) => {
      const res = await managed(organizer.agent, { status, sort: 'title', order: 'asc' });
      expect(names(res)).toEqual(expected);
      expect(res.body.data.every((event) => event.status === status)).toBe(true);
    },
  );

  it('counts the seats of a draft from its layout', async () => {
    const res = await managed(organizer.agent, { status: 'DRAFT' });
    expect(res.body.data[0]).toMatchObject({ totalSeats: 11, minPriceCents: 3000, maxPriceCents: 5000 });
    expect(res.body.data[0]).not.toHaveProperty('layout');
  });
});
