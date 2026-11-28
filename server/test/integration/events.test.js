import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServices } from '../../src/services/index.js';
import { auditEntries, signUp } from '../helpers/accounts.js';
import { createReservation, exec, openDatabase, rows } from '../helpers/db.js';
import { makeEvent, newEvent, tinyLayout } from '../helpers/events.js';
import { buildTestApp } from '../helpers/testApp.js';

const API = '/api/v1';
let db;
let app;
let clock;
let services;
let organizer;
let other;
let admin;
let attendee;

beforeAll(async () => {
  db = openDatabase();
  const built = buildTestApp({ sequelize: db, env: { LOGIN_MAX_FAILURES: '100', MAX_CAPACITY: '500' } });
  ({ app, clock } = built);
  services = createServices({ sequelize: db, clock, config: built.config });
  [organizer, other, admin, attendee] = await Promise.all(
    ['ORGANIZER', 'ORGANIZER', 'ADMIN', 'ATTENDEE'].map((role) => signUp({ app, db, role })),
  );
});

afterAll(() => db.close());

const get = (agent, id) => agent.get(`${API}/events/${id}`);
const patch = (agent, id, body) => agent.patch(`${API}/events/${id}`).send(body);
const post = (agent, id, action) => agent.post(`${API}/events/${id}/${action}`);
const seatRows = (eventId) =>
  rows(
    db,
    `SELECT id, section_id || '-' || row_label || '-' || seat_number AS key, price_cents
       FROM seats WHERE event_id = :eventId ORDER BY section_id, row_label, seat_number`,
    { eventId },
  );
const idsOf = async (eventId, ...keys) => {
  const all = await seatRows(eventId);
  return keys.map((key) => all.find((seat) => seat.key === key).id);
};

/** A reservation in the time of the fake clock; `ttl` is in seconds. */
async function reserve(eventId, seatIds, { status = 'HELD', ttl = 300 } = {}) {
  const reservation = await createReservation(db, { userId: attendee.id, eventId, seatIds, status });
  await exec(
    db,
    `UPDATE reservations SET created_at = '2027-01-01', expires_at = :expiresAt WHERE id = :id`,
    { id: reservation.reservationId, expiresAt: new Date(clock.now().getTime() + ttl * 1000) },
  );
  return reservation;
}

describe('authorization matrix: events', () => {
  let draft;
  let published;
  beforeAll(async () => {
    draft = await makeEvent(organizer.agent, { publish: false });
    published = await makeEvent(organizer.agent);
  });

  const writes = [
    ['create', (agent) => agent.post(`${API}/events`).send(newEvent())],
    ['edit', (agent) => patch(agent, published.id, { title: 'Hijacked' })],
    ['delete', (agent) => agent.delete(`${API}/events/${draft.id}`)],
    ['publish', (agent) => post(agent, draft.id, 'publish')],
    ['cancel', (agent) => post(agent, published.id, 'cancel')],
    ['list managed', (agent) => agent.get(`${API}/organizer/events`)],
    ['templates', (agent) => agent.get(`${API}/layout-templates`)],
  ];

  it.each(writes)('%s: 401 for guests, 403 for attendees', async (_name, send) => {
    expect((await send(request(app))).status).toBe(401);
    expect((await send(attendee.agent)).status).toBe(403);
  });

  it('W3.5: another organizer cannot touch the event, and the attempt is recorded', async () => {
    const res = await patch(other.agent, published.id, { title: 'Hijacked' });
    expect(res.status).toBe(403);
    expect((await post(other.agent, published.id, 'cancel')).status).toBe(403);
    expect((await get(request(app), published.id)).body.event).toMatchObject({
      title: published.title,
      status: 'PUBLISHED',
    });
    expect((await auditEntries(db, published.id)).slice(-2)).toMatchObject([
      { actor_id: other.id, action: 'EVENT_UPDATED', outcome: 'REJECTED', reason: 'FORBIDDEN' },
      { actor_id: other.id, action: 'EVENT_CANCELLED', outcome: 'REJECTED', reason: 'FORBIDDEN' },
    ]);
  });

  it("W3.1: a draft does not exist for anyone but its organizer and admins", async () => {
    for (const agent of [request(app), attendee.agent, other.agent]) {
      expect((await get(agent, draft.id)).status).toBe(404);
      expect((await agent.get(`${API}/events/${draft.id}/seats`)).status).toBe(404);
    }
    expect((await patch(other.agent, draft.id, { title: 'x' })).status).toBe(404);
    expect((await get(organizer.agent, draft.id)).body.event).toMatchObject({ canManage: true });
    expect((await get(admin.agent, draft.id)).body.event).toMatchObject({ canManage: true });
  });

  it('an admin manages events of others', async () => {
    const event = await makeEvent(organizer.agent, { publish: false });
    expect((await patch(admin.agent, event.id, { title: 'By admin' })).status).toBe(200);
    expect((await post(admin.agent, event.id, 'publish')).status).toBe(200);
    expect((await post(admin.agent, event.id, 'cancel')).status).toBe(200);
  });
});

describe('FR-E1: creating and editing drafts', () => {
  it('W3.1: creates a draft owned by the organizer, audited', async () => {
    const body = newEvent();
    const res = await organizer.agent.post(`${API}/events`).send(body);
    expect(res.status).toBe(201);
    expect(res.body.event).toMatchObject({ ...body, status: 'DRAFT', layoutVersion: 1 });
    expect(res.body.event.sections).toEqual([
      { id: 'A', total: 8, available: 8 },
      { id: 'P', total: 3, available: 3 },
    ]);
    expect(await seatRows(res.body.event.id)).toEqual([]);
    expect(await auditEntries(db, res.body.event.id)).toMatchObject([
      { actor_id: organizer.id, action: 'EVENT_CREATED', outcome: 'SUCCESS', details: { seats: 11 } },
    ]);
  });

  it('FR-L2: an invalid layout is refused with the exact field', async () => {
    const layout = tinyLayout();
    layout.sections[0].rows[1].label = 'A';
    layout.sections[1].capacity = 500;
    const res = await organizer.agent.post(`${API}/events`).send(newEvent({ layout }));
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((detail) => detail.field)).toEqual([
      'body.layout.sections.0.rows.1.label',
      'body.layout.sections',
    ]);
  });

  it('refuses a start in the past, on create and on edit', async () => {
    const startsAt = clock.now().toISOString();
    const event = await makeEvent(organizer.agent, { publish: false });
    for (const res of [
      await organizer.agent.post(`${API}/events`).send(newEvent({ startsAt })),
      await patch(organizer.agent, event.id, { startsAt }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.error.details[0].field).toBe('body.startsAt');
    }
  });

  it('a draft can lose and reprice seats; one entry holds before and after', async () => {
    const event = await makeEvent(organizer.agent, { publish: false });
    const layout = tinyLayout();
    layout.sections.pop();
    layout.sections[0].price = 100;
    const res = await patch(organizer.agent, event.id, { title: 'Renamed', layout });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ title: 'Renamed', layout, layoutVersion: 2, description: event.description });
    const entries = await auditEntries(db, event.id);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      action: 'EVENT_UPDATED',
      details: { before: { title: event.title, seats: 11 }, after: { title: 'Renamed', seats: 8, layoutVersion: 2 } },
    });
  });

  it('sending the same values again changes nothing', async () => {
    const event = await makeEvent(organizer.agent);
    const { title, description, venue, startsAt, layout } = event;
    const res = await patch(organizer.agent, event.id, { title, description, venue, startsAt, layout });
    expect(res.status).toBe(200);
    expect(res.body.event.layoutVersion).toBe(1);
    expect((await auditEntries(db, event.id)).map((entry) => entry.action)).toEqual(['EVENT_CREATED', 'EVENT_PUBLISHED']);
  });

  it('deletes a draft but keeps its history; a published event stays', async () => {
    const draft = await makeEvent(organizer.agent, { publish: false });
    expect((await organizer.agent.delete(`${API}/events/${draft.id}`)).status).toBe(204);
    expect((await get(organizer.agent, draft.id)).status).toBe(404);
    expect((await auditEntries(db, draft.id)).at(-1)).toMatchObject({ action: 'EVENT_DELETED', outcome: 'SUCCESS' });

    const published = await makeEvent(organizer.agent);
    const res = await organizer.agent.delete(`${API}/events/${published.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
  });
});

describe('FR-E3: publishing', () => {
  it('W3.2: creates exactly one row per place and shows the event', async () => {
    const event = await makeEvent(organizer.agent);
    const seats = await seatRows(event.id);
    expect(seats.map((seat) => seat.key)).toEqual([
      'A-A-1', 'A-A-2', 'A-A-3', 'A-A-4', 'A-B-1', 'A-B-2', 'A-B-3', 'A-B-4', 'P--1', 'P--2', 'P--3',
    ]);
    expect(seats.at(-1).price_cents).toBe(3000);
    expect((await get(request(app), event.id)).body.event).toMatchObject({ status: 'PUBLISHED', canManage: false });
  });

  it('two simultaneous publishes: one wins, seats exist once', async () => {
    const event = await makeEvent(organizer.agent, { publish: false });
    const results = await Promise.all([1, 2, 3].map(() => post(organizer.agent, event.id, 'publish')));
    expect(results.map((res) => res.status).sort()).toEqual([200, 409, 409]);
    expect(await seatRows(event.id)).toHaveLength(11);
  });

  it('a draft whose start has passed cannot be published', async () => {
    const event = await makeEvent(organizer.agent, { publish: false });
    await exec(db, `UPDATE events SET starts_at = '2027-01-01' WHERE id = :id`, { id: event.id });
    const res = await post(organizer.agent, event.id, 'publish');
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].field).toBe('body.startsAt');
    expect(await seatRows(event.id)).toEqual([]);
  });

  it('AUD-2: if the audit entry fails, nothing is published', async () => {
    const event = await makeEvent(organizer.agent, { publish: false });
    const { AuditEntry } = db.models;
    const create = vi.spyOn(AuditEntry, 'create').mockRejectedValueOnce(new Error('disk full'));
    try {
      const ctx = { actor: { id: organizer.id, role: 'ORGANIZER' } };
      await expect(services.events.publish(ctx, event.id)).rejects.toThrow('disk full');
    } finally {
      create.mockRestore();
    }
    expect((await get(organizer.agent, event.id)).body.event.status).toBe('DRAFT');
    expect(await seatRows(event.id)).toEqual([]);
  });
});

describe('FR-E2, INV-7: editing a published layout', () => {
  it('adds seats and leaves existing ones alone', async () => {
    const event = await makeEvent(organizer.agent);
    const before = await seatRows(event.id);
    const layout = tinyLayout();
    layout.sections[0].rows.push({ label: 'C', seats: 2, offset: 1 });
    layout.sections[0].name = 'Front';
    const res = await patch(organizer.agent, event.id, { layout });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ layout, layoutVersion: 2 });
    const after = await seatRows(event.id);
    expect(after).toHaveLength(13);
    expect(after).toEqual(expect.arrayContaining(before));
  });

  it('W3.3: removing a held or sold seat is refused with its name; nothing changes', async () => {
    const event = await makeEvent(organizer.agent);
    await reserve(event.id, await idsOf(event.id, 'A-B-4'));
    await reserve(event.id, await idsOf(event.id, 'A-B-3'), { status: 'CONFIRMED' });
    const layout = tinyLayout();
    layout.sections[0].rows[1].seats = 1;
    const res = await patch(organizer.agent, event.id, { layout, title: 'Also new' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'SEAT_IN_USE',
      details: [{ issue: 'Seat A-B-3 is in checkout or sold' }, { issue: 'Seat A-B-4 is in checkout or sold' }],
    });
    expect((await get(organizer.agent, event.id)).body.event).toMatchObject({
      title: event.title,
      layout: tinyLayout(),
    });
    expect((await auditEntries(db, event.id)).at(-1)).toMatchObject({ outcome: 'REJECTED', reason: 'SEAT_IN_USE' });
  });

  it.each([
    ['removing a free seat', (layout) => (layout.sections[0].rows[1].seats = 3)],
    ['shrinking a standing zone', (layout) => (layout.sections[1].capacity = 2)],
    ['changing a price', (layout) => (layout.sections[0].price = 1)],
  ])('%s is refused', async (_name, change) => {
    const event = await makeEvent(organizer.agent);
    const layout = tinyLayout();
    change(layout);
    const res = await patch(organizer.agent, event.id, { layout });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].field).toBe('body.layout');
    expect(await seatRows(event.id)).toHaveLength(11);
  });
});

describe('FR-E4: cancelling', () => {
  it('W3.4: cancels every hold and ticket with the event, audited one by one', async () => {
    const event = await makeEvent(organizer.agent);
    const held = await reserve(event.id, await idsOf(event.id, 'A-A-1', 'A-A-2'));
    const sold = await reserve(event.id, await idsOf(event.id, 'A-B-1'), { status: 'CONFIRMED' });
    const expired = await reserve(event.id, await idsOf(event.id, 'A-B-2'), { status: 'EXPIRED' });
    const elsewhere = await makeEvent(organizer.agent);
    const untouched = await reserve(elsewhere.id, await idsOf(elsewhere.id, 'A-A-1'));

    const res = await post(organizer.agent, event.id, 'cancel');
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({ status: 'CANCELLED', sections: [{ available: 8 }, { available: 3 }] });

    const statusOf = async ({ reservationId }) =>
      (await rows(db, 'SELECT DISTINCT status FROM tickets WHERE reservation_id = :reservationId', { reservationId }))[0]
        .status;
    expect(await Promise.all([held, sold, expired, untouched].map(statusOf))).toEqual([
      'CANCELLED', 'CANCELLED', 'EXPIRED', 'HELD',
    ]);

    const entries = await rows(
      db,
      `SELECT action, target_id, reservation_id FROM audit_log
        WHERE event_id = :id AND action LIKE '%CANCELLED' ORDER BY id`,
      { id: event.id },
    );
    expect(entries[0].action).toBe('EVENT_CANCELLED');
    expect(entries.slice(1, 3).map((entry) => entry.target_id).sort()).toEqual(
      [held.reservationId, sold.reservationId].sort(),
    );
    expect(entries.slice(3)).toEqual([
      { action: 'TICKET_CANCELLED', target_id: sold.ticketIds[0], reservation_id: sold.reservationId },
    ]);
  });

  it('drafts, cancelled and started events cannot be cancelled', async () => {
    const draft = await makeEvent(organizer.agent, { publish: false });
    const cancelled = await makeEvent(organizer.agent);
    await post(organizer.agent, cancelled.id, 'cancel');
    const started = await makeEvent(organizer.agent);
    await exec(db, 'UPDATE events SET starts_at = :now WHERE id = :id', { id: started.id, now: clock.now() });
    for (const { id } of [draft, cancelled, started]) {
      const res = await post(organizer.agent, id, 'cancel');
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('INVALID_TRANSITION');
    }
    expect((await get(request(app), started.id)).body.event.status).toBe('CLOSED');
    expect((await patch(organizer.agent, started.id, { title: 'Too late' })).status).toBe(409);
  });

  it('unknown and malformed ids', async () => {
    expect((await post(organizer.agent, randomUUID(), 'cancel')).status).toBe(404);
    expect((await get(request(app), 'nope')).status).toBe(400);
  });
});

describe('FR-B2: seat states', () => {
  it('shows free, held and taken; a hold past its time is free again', async () => {
    const event = await makeEvent(organizer.agent);
    await reserve(event.id, await idsOf(event.id, 'A-A-1', 'P--1'));
    await reserve(event.id, await idsOf(event.id, 'A-A-2'), { status: 'CONFIRMED' });
    await reserve(event.id, await idsOf(event.id, 'A-A-3'), { ttl: 0 });
    await reserve(event.id, await idsOf(event.id, 'A-A-4'), { status: 'CANCELLED' });

    const res = await request(app).get(`${API}/events/${event.id}/seats`);
    expect(res.status).toBe(200);
    expect(res.body.seats).toHaveLength(8);
    expect(res.body.seats.slice(0, 4).map((seat) => seat.state)).toEqual(['HELD', 'TAKEN', 'FREE', 'FREE']);
    expect(res.body.sections).toEqual([
      { id: 'A', total: 8, available: 6 },
      { id: 'P', total: 3, available: 2 },
    ]);
    // Nobody can tell who holds what.
    expect(Object.keys(res.body.seats[0]).sort()).toEqual(['id', 'rowLabel', 'seatNumber', 'sectionId', 'state']);
    expect((await get(request(app), event.id)).body.event.sections).toEqual(res.body.sections);
  });
});
