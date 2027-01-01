// Package AUD: the scenarios of docs/testing.md §7, on a real database.
import { randomUUID } from 'node:crypto';
import { AUDIT_ACTIONS } from '@f1/shared';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PASSWORD, auditEntries, newAccount, signUp } from '../helpers/accounts.js';
import { exec, expectPgError, openDatabase, rows } from '../helpers/db.js';
import { makeEvent, newEvent } from '../helpers/events.js';
import { anyPlaces, assertInvariants } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';
import { reconstructTimeline, storedState } from '../helpers/timeline.js';

const API = '/api/v1';
let db;
let app;
let clock;
let payments;
let services;
let admin;
let organizer;
let otherOrganizer;

beforeAll(async () => {
  db = openDatabase();
  ({ app, clock, payments, services } = buildTestApp({ sequelize: db, env: { LOGIN_MAX_FAILURES: '1000' } }));
  [admin, organizer, otherOrganizer] = await Promise.all([
    signUp({ app, db, role: 'ADMIN', firstName: 'Ada', lastName: 'Admin' }),
    signUp({ app, db, role: 'ORGANIZER', firstName: 'Oana', lastName: 'Organizer' }),
    signUp({ app, db, role: 'ORGANIZER' }),
  ]);
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => db.close());

const newUser = (account) => signUp({ app, db, ...account });
const hold = (user, event, body = anyPlaces(1)) => user.agent.post(`${API}/events/${event.id}/reservations`).send(body);
const act = (user, id, action) => user.agent.post(`${API}/reservations/${id}/${action}`);
const historyOf = (user, id, kind = 'reservations') => user.agent.get(`${API}/${kind}/${id}/history`);
const refusal = (res) => [res.status, res.body.error?.code];
const lastId = async () => (await rows(db, 'SELECT coalesce(max(id), 0) AS id FROM audit_log'))[0].id;
const entriesAfter = (id) => rows(db, 'SELECT * FROM audit_log WHERE id > :id ORDER BY id', { id });
async function held(user, event, body) {
  const res = await hold(user, event, body);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.reservation;
}

it('AUD-1: every action of FR-U1 writes exactly its entries, with who, what and when', async () => {
  const seen = new Set();
  /** Runs one step and compares the entries it added. `actor: null` is the system. */
  async function step(actor, expected, work) {
    clock.advance(1);
    const before = await lastId();
    const result = await work();
    const added = await entriesAfter(before);
    expect(added.map(({ action }) => action)).toEqual(expected);
    for (const entry of added) {
      const actorId = actor === 'new user' ? entry.target_id : (actor?.id ?? null);
      expect(entry).toMatchObject({ actor_id: actorId, actor_type: actorId ? 'USER' : 'SYSTEM', occurred_at: clock.now() });
      expect(Object.keys(entry.details).length).toBeGreaterThan(0);
      if (actor) expect(entry.request_id).toBeTruthy();
      seen.add(entry.action);
    }
    return result;
  }
  const patchUser = (id, changes) => admin.agent.patch(`${API}/admin/users/${id}`).send(changes);

  const { body } = await step('new user', ['USER_REGISTERED'], () =>
    request(app).post(`${API}/auth/register`).send(newAccount()),
  );
  const { id: userId } = body.user;
  await step(admin, ['USER_ROLE_CHANGED'], () => patchUser(userId, { role: 'ORGANIZER' }));
  await step(admin, ['USER_DEACTIVATED'], () => patchUser(userId, { isActive: false }));
  await step(admin, ['USER_REACTIVATED'], () => patchUser(userId, { isActive: true }));

  const setSignUp = (registrationOpen) => admin.agent.patch(`${API}/admin/settings`).send({ registrationOpen });
  await step(admin, ['REGISTRATION_CLOSED'], () => setSignUp(false));
  await step(admin, ['REGISTRATION_OPENED'], () => setSignUp(true));

  const events = organizer.agent;
  const create = () => events.post(`${API}/events`).send(newEvent());
  const draft = (await step(organizer, ['EVENT_CREATED'], create)).body.event;
  await step(organizer, ['EVENT_DELETED'], () => events.delete(`${API}/events/${draft.id}`));
  const event = (await create()).body.event;
  await step(organizer, ['EVENT_UPDATED'], () => events.patch(`${API}/events/${event.id}`).send({ venue: 'Elsewhere' }));
  await step(organizer, ['EVENT_PUBLISHED'], () => events.post(`${API}/events/${event.id}/publish`));

  const user = await newUser();
  await step(user, ['HOLD_CREATED'], () => held(user, event));
  clock.advance(300);
  await step(null, ['HOLD_EXPIRED'], () => services.reservations.sweep());

  const { id } = await held(user, event, anyPlaces(2));
  payments.next('DECLINE');
  await step(user, ['PAYMENT_REQUESTED', 'PAYMENT_FAILED'], () => act(user, id, 'confirm'));
  await step(
    user,
    ['PAYMENT_REQUESTED', 'PAYMENT_SUCCEEDED', 'RESERVATION_CONFIRMED', 'TICKET_ISSUED', 'TICKET_ISSUED'],
    () => act(user, id, 'confirm'),
  );
  await step(user, ['RESERVATION_CANCELLED', 'TICKET_CANCELLED', 'TICKET_CANCELLED', 'PAYMENT_REFUNDED'], () =>
    act(user, id, 'cancel'),
  );
  // Repeating a request changes nothing, so it writes nothing.
  await step(user, [], () => act(user, id, 'cancel'));

  const kept = (await act(user, (await held(user, event)).id, 'confirm')).body.reservation;
  await step(organizer, ['TICKET_CHECKED_IN'], () =>
    events.post(`${API}/events/${event.id}/check-ins`).send({ code: kept.seats[0].code }),
  );
  await step(organizer, ['EVENT_CANCELLED', 'RESERVATION_CANCELLED', 'TICKET_CANCELLED'], () =>
    events.post(`${API}/events/${event.id}/cancel`),
  );
  await step(null, ['PAYMENT_REFUNDED'], () => services.reservations.sweep());

  expect([...seen].sort()).toEqual([...AUDIT_ACTIONS].sort());
  await assertInvariants(db, event.id);
});

describe('AUD-2: a change and its entry are stored together or not at all', () => {
  const failOnce = (method) =>
    vi.spyOn(db.models.AuditEntry, method).mockRejectedValueOnce(new Error('disk full'));

  it('hold', async () => {
    const [user, event] = [await newUser(), await makeEvent(organizer.agent)];
    failOnce('create');
    expect((await hold(user, event)).status).toBe(500);
    expect(await rows(db, 'SELECT 1 FROM reservations WHERE event_id = :id', { id: event.id })).toEqual([]);
    expect((await hold(user, event)).status).toBe(201);
    await assertInvariants(db, event.id);
  });

  it('confirm: the entries already written in the same change are gone too; trying again charges once', async () => {
    const [user, event] = [await newUser(), await makeEvent(organizer.agent)];
    const { id } = await held(user, event);
    const charges = payments.charges.size;
    failOnce('bulkCreate'); // TICKET_ISSUED, after RESERVATION_CONFIRMED was written
    expect((await act(user, id, 'confirm')).status).toBe(500);
    expect(await storedState(db, id)).toMatchObject({ reservation: 'HELD' });
    expect((await auditEntries(db, id)).map(({ action }) => action)).toEqual(['HOLD_CREATED']);
    expect((await act(user, id, 'confirm')).status).toBe(200);
    expect(payments.charges.size).toBe(charges + 1);
    await assertInvariants(db, event.id);
  });

  it('cancel and expiry', async () => {
    const [user, event] = [await newUser(), await makeEvent(organizer.agent)];
    const { id } = await held(user, event);
    failOnce('create');
    expect((await act(user, id, 'cancel')).status).toBe(500);
    expect((await storedState(db, id)).reservation).toBe('HELD');
    clock.advance(300);
    failOnce('bulkCreate');
    await expect(services.reservations.sweep()).rejects.toThrow('disk full');
    expect((await storedState(db, id)).reservation).toBe('HELD');
    await services.reservations.sweep();
    expect((await storedState(db, id)).reservation).toBe('EXPIRED');
    await assertInvariants(db, event.id);
  });
});

it('AUD-3, FR-U3: refused attempts stay on record with the reason and the actor', async () => {
  const [user, stranger] = [await newUser(), await newUser()];
  const event = await makeEvent(organizer.agent);
  const late = await held(user, event);
  clock.advance(300);
  const cancelled = await held(user, event);
  await act(user, cancelled.id, 'cancel');
  const seats = (await request(app).get(`${API}/events/${event.id}/seats`)).body.seats;
  const taken = await held(user, event, { seatIds: [seats[0].id] });

  for (const [actor, work, target, action, reason] of [
    [user, () => act(user, late.id, 'confirm'), late.id, 'RESERVATION_CONFIRMED', 'HOLD_EXPIRED'],
    [stranger, () => act(stranger, taken.id, 'cancel'), taken.id, 'RESERVATION_CANCELLED', 'NOT_FOUND'],
    [user, () => act(user, cancelled.id, 'confirm'), cancelled.id, 'RESERVATION_CONFIRMED', 'INVALID_TRANSITION'],
    [stranger, () => hold(stranger, event, { seatIds: [seats[0].id] }), event.id, 'HOLD_CREATED', 'SEAT_UNAVAILABLE'],
  ]) {
    const res = await work();
    expect(res.body.error.code).toBe(reason);
    expect(await auditEntries(db, target)).toContainEqual(
      expect.objectContaining({ actor_id: actor.id, action, outcome: 'REJECTED', reason, request_id: res.headers['x-request-id'] }),
    );
  }
});

describe('AUD-4, FR-U4: nobody can change the log', () => {
  it.each([
    [`UPDATE audit_log SET outcome = 'SUCCESS'`],
    ['DELETE FROM audit_log'],
    ['TRUNCATE audit_log'],
  ])('the database refuses the API: %s', async (sql) => {
    await expectPgError(exec(db, sql), '42501');
  });

  it('there is no route to write, not even for admins', async () => {
    const before = await lastId();
    for (const path of ['/admin/audit-log', `/admin/audit-log/${before}`, `/reservations/${randomUUID()}/history`]) {
      for (const method of ['post', 'put', 'patch', 'delete']) {
        expect((await admin.agent[method](API + path).send({ outcome: 'SUCCESS' })).status, `${method} ${path}`).toBe(404);
      }
    }
    expect(await lastId()).toBe(before);
  });

  it('W4.3: only admins read the whole log', async () => {
    const user = await newUser();
    expect((await request(app).get(`${API}/admin/audit-log`)).status).toBe(401);
    expect((await user.agent.get(`${API}/admin/audit-log`)).status).toBe(403);
    expect((await organizer.agent.get(`${API}/admin/audit-log`)).status).toBe(403);
    expect((await admin.agent.get(`${API}/admin/audit-log`)).status).toBe(200);
  });
});

describe('AUD-5, FR-U5: the log alone tells what happened', () => {
  it('W4.2: hold, confirm, cancel', async () => {
    const user = await newUser({ firstName: 'Ana', lastName: 'Pop' });
    const event = await makeEvent(organizer.agent);
    const start = clock.now();
    const { id, seats } = await held(user, event, anyPlaces(2));
    clock.advance(60);
    await act(user, id, 'confirm');
    clock.advance(60);
    await act(organizer, id, 'cancel');

    const timeline = await reconstructTimeline(db, id);
    const { entries, ...state } = timeline;
    expect(state).toEqual(await storedState(db, id));
    expect(state.reservation).toBe('CANCELLED');
    const seconds = (entry) => (entry.occurred_at - start) / 1000;
    const told = entries.map((entry) => [entry.action, entry.actor_id === user.id ? 'owner' : 'organizer', seconds(entry)]);
    expect(told).toEqual([
      ['HOLD_CREATED', 'owner', 0],
      ['PAYMENT_REQUESTED', 'owner', 60],
      ['PAYMENT_SUCCEEDED', 'owner', 60],
      ['RESERVATION_CONFIRMED', 'owner', 60],
      ['TICKET_ISSUED', 'owner', 60],
      ['TICKET_ISSUED', 'owner', 60],
      ['RESERVATION_CANCELLED', 'organizer', 120],
      ['TICKET_CANCELLED', 'organizer', 120],
      ['TICKET_CANCELLED', 'organizer', 120],
      ['PAYMENT_REFUNDED', 'organizer', 120],
    ]);

    // The API tells the same story, and one ticket's story leaves the other ticket out.
    const { history } = (await historyOf(admin, id)).body;
    expect(history).toMatchObject({ reservationId: id, event: { id: event.id, title: event.title } });
    expect(history.entries.map(({ id: entryId }) => entryId)).toEqual(entries.map(({ id: entryId }) => entryId));
    expect(history.entries[0].actor).toEqual({ kind: 'OWNER', name: 'Ana Pop' });
    expect(history.entries.at(-1).actor).toEqual({ kind: 'ORGANIZER', name: 'Oana Organizer' });

    const ticket = (await historyOf(user, seats[1].ticketId, 'tickets')).body.history.entries;
    expect(ticket.filter(({ target }) => target.type === 'ticket')).toMatchObject([
      { action: 'TICKET_ISSUED', target: { id: seats[1].ticketId }, details: { seat: 'A-A-2' }, actor: { kind: 'YOU' } },
      { action: 'TICKET_CANCELLED', target: { id: seats[1].ticketId }, details: { seat: 'A-A-2' } },
    ]);
    expect(ticket).toHaveLength(8);
  });

  it('hold, expire: the system did it', async () => {
    const user = await newUser();
    const { id } = await held(user, await makeEvent(organizer.agent));
    clock.advance(300);
    await services.reservations.sweep();
    const { entries, reservation } = await reconstructTimeline(db, id);
    expect(reservation).toBe('EXPIRED');
    expect(entries.map(({ action, actor_type: type }) => [action, type])).toEqual([
      ['HOLD_CREATED', 'USER'],
      ['HOLD_EXPIRED', 'SYSTEM'],
    ]);
    expect((await historyOf(user, id)).body.history.entries[1].actor).toEqual({ kind: 'SYSTEM', name: null });
  });

  it('a declined payment, then a cancelled event', async () => {
    const user = await newUser();
    const event = await makeEvent(organizer.agent);
    const { id } = await held(user, event);
    payments.next('DECLINE');
    await act(user, id, 'confirm');
    await act(user, id, 'confirm');
    await organizer.agent.post(`${API}/events/${event.id}/cancel`);
    await services.reservations.sweep();
    const { entries, ...state } = await reconstructTimeline(db, id);
    expect(state).toEqual(await storedState(db, id));
    expect(Object.values(state.payments).sort()).toEqual(['FAILED', 'REFUNDED']);
    expect(entries.at(-1)).toMatchObject({ action: 'PAYMENT_REFUNDED', actor_type: 'SYSTEM' });
  });
});

describe('AUD-6: who may read a history', () => {
  it('owner, organizer of the event and admins; for others it does not exist', async () => {
    const [owner, stranger] = [await newUser({ firstName: 'Olga' }), await newUser({ firstName: 'Stefan' })];
    const { id, seats } = await held(owner, await makeEvent(organizer.agent));
    await act(stranger, id, 'cancel');

    for (const [kind, target] of [['reservations', id], ['tickets', seats[0].ticketId]]) {
      for (const user of [owner, organizer, admin]) expect((await historyOf(user, target, kind)).status).toBe(200);
      for (const user of [stranger, otherOrganizer]) {
        expect(refusal(await historyOf(user, target, kind))).toEqual([404, 'NOT_FOUND']);
      }
      expect(refusal(await historyOf({ agent: request(app) }, target, kind))).toEqual([401, 'UNAUTHENTICATED']);
      expect(refusal(await historyOf(admin, randomUUID(), kind))).toEqual([404, 'NOT_FOUND']);
      expect(refusal(await historyOf(admin, 'nope', kind))).toEqual([400, 'VALIDATION_ERROR']);
    }

    // The attempt is part of the story, but only admins learn the outsider's name.
    const attempt = async (user) => (await historyOf(user, id)).body.history.entries.at(-1);
    expect(await attempt(owner)).toMatchObject({ outcome: 'REJECTED', actor: { kind: 'OTHER', name: null } });
    expect((await attempt(organizer)).actor).toEqual({ kind: 'OTHER', name: null });
    expect((await attempt(admin)).actor.name).toMatch(/^Stefan /);
    expect(JSON.stringify((await historyOf(owner, id)).body)).not.toContain(stranger.id);
  });
});

it('AUD-7: no passwords, session tokens or ticket codes in the log', async () => {
  const before = await lastId();
  const account = newAccount();
  const agent = request.agent(app);
  const registered = await agent.post(`${API}/auth/register`).send(account);
  await agent.post(`${API}/auth/login`).send({ email: account.email, password: PASSWORD });
  const user = { agent, id: registered.body.user.id };
  const event = await makeEvent(organizer.agent);
  const { id } = await held(user, event, anyPlaces(2));
  const confirmed = await act(user, id, 'confirm');
  for (const { code } of confirmed.body.reservation.seats) {
    // Taken in, and refused the second time.
    await organizer.agent.post(`${API}/events/${event.id}/check-ins`).send({ code });
    await organizer.agent.post(`${API}/events/${event.id}/check-ins`).send({ code });
  }
  await act(user, id, 'cancel');
  await hold(user, event, anyPlaces(20));

  const token = registered.headers['set-cookie'][0].match(/^sid=([^;]+)/)[1];
  const codes = confirmed.body.reservation.seats.map(({ code }) => code);
  const hashes = await rows(db, 'SELECT password_hash AS hash FROM users WHERE id = :id', { id: user.id });
  const entries = await entriesAfter(before);
  expect(entries.length).toBeGreaterThan(8);
  const text = JSON.stringify(entries);
  for (const secret of [PASSWORD, token, account.email, hashes[0].hash, ...codes]) expect(text).not.toContain(secret);
  expect(text).not.toMatch(/password|token|cookie|\$argon2|"\d{13,19}"/i);
});

it('AUD-8: entries of one request share its id, are complete and in order', async () => {
  const user = await newUser();
  const { id } = await held(user, await makeEvent(organizer.agent), anyPlaces(2));
  const before = await lastId();
  const res = await act(user, id, 'confirm');
  const entries = await entriesAfter(before);
  expect(entries).toHaveLength(5);
  expect(new Set(entries.map((entry) => entry.request_id))).toEqual(new Set([res.headers['x-request-id']]));
  entries.forEach((entry, i) => {
    for (const column of ['occurred_at', 'actor_type', 'action', 'target_type', 'target_id', 'outcome', 'event_id']) {
      expect(entry[column], column).not.toBeNull();
    }
    if (i === 0) return;
    expect(BigInt(entry.id)).toBeGreaterThan(BigInt(entries[i - 1].id));
    expect(entry.occurred_at.getTime()).toBeGreaterThanOrEqual(entries[i - 1].occurred_at.getTime());
  });
});

describe('FR-U6: the whole log', () => {
  const list = async (query) => (await admin.agent.get(`${API}/admin/audit-log`).query(query)).body;

  it('filters by actor, target, action, outcome and time, newest first, in pages', async () => {
    clock.advance(1000);
    const tag = `Zed${randomUUID().slice(0, 6)}`;
    const user = await newUser({ firstName: tag, lastName: 'Q_a' });
    const event = await makeEvent(organizer.agent);
    const from = clock.now().toISOString();
    const { id } = await held(user, event);
    clock.advance(100);
    const to = clock.now().toISOString();
    await act(user, id, 'confirm');
    await act(user, (await held(user, event)).id, 'cancel');
    await hold(user, event, anyPlaces(3, 'P')).then(() => hold(user, event, anyPlaces(3, 'P')));

    const actions = async (query) => (await list(query)).data.map(({ action }) => action);
    expect(await actions({ target: id })).toEqual([
      'TICKET_ISSUED',
      'RESERVATION_CONFIRMED',
      'PAYMENT_SUCCEEDED',
      'PAYMENT_REQUESTED',
      'HOLD_CREATED',
    ]);
    expect((await actions({ target: id, order: 'asc' }))[0]).toBe('HOLD_CREATED');
    expect(await actions({ target: id, from, to })).toEqual(['HOLD_CREATED']);
    expect(await actions({ target: event.id, outcome: 'REJECTED' })).toEqual(['HOLD_CREATED']);
    expect(await actions({ actor: user.id, action: 'USER_REGISTERED' })).toEqual(['USER_REGISTERED']);
    const everything = await list({ actor: user.id });
    for (const actor of [tag, `${tag} q_a`, user.email.toUpperCase()]) {
      expect((await list({ actor })).total, actor).toBe(everything.total);
    }
    expect((await list({ actor: `${tag}%` })).total).toBe(0);
    expect((await list({ actor: 'System', target: id })).total).toBe(0);

    const pages = await Promise.all([1, 2].map((page) => list({ target: id, pageSize: 3, page })));
    expect(pages.map(({ data, total }) => [data.length, total])).toEqual([[3, 5], [2, 5]]);
    expect(pages[0].data[0]).toMatchObject({
      outcome: 'SUCCESS',
      actor: { kind: 'USER', id: user.id, name: `${tag} Q_a`, email: user.email },
      target: { type: 'ticket' },
      reservationId: id,
      event: { id: event.id, title: event.title },
    });
  });

  it('shows what the system did', async () => {
    const { data } = await list({ actor: 'system', pageSize: 100 });
    expect(data.length).toBeGreaterThan(0);
    expect(data.every(({ actor }) => actor.kind === 'SYSTEM')).toBe(true);
  });

  it.each([
    { action: 'NOPE' },
    { outcome: 'NOPE' },
    { target: 'nope' },
    { actor: '\0' },
    { from: 'yesterday' },
    { from: '2027-02-01T00:00:00Z', to: '2027-01-01T00:00:00Z' },
    { sort: 'reason' },
    { nope: 1 },
  ])('refuses the invalid query %j', async (query) => {
    expect(refusal(await admin.agent.get(`${API}/admin/audit-log`).query(query))).toEqual([400, 'VALIDATION_ERROR']);
  });
});
