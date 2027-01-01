import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { auditEntries, signUp } from '../helpers/accounts.js';
import { exec, openDatabase, rows } from '../helpers/db.js';
import { makeEvent, tinyLayout } from '../helpers/events.js';
import { anyPlaces, assertInvariants, oneRow, publishEvent, seatsOnly } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';

const API = '/api/v1';
let db;
let app;
let clock;
let payments;
let services;
let organizer;
let otherOrganizer;
let admin;

beforeAll(async () => {
  db = openDatabase();
  const env = { LOGIN_MAX_FAILURES: '1000' };
  ({ app, clock, payments, services } = buildTestApp({ sequelize: db, env }));
  [organizer, otherOrganizer, admin] = await Promise.all(
    ['ORGANIZER', 'ORGANIZER', 'ADMIN'].map((role) => signUp({ app, db, role })),
  );
});
afterAll(() => db.close());

const newUser = () => signUp({ app, db });
const hold = (user, event, body, key) => {
  const req = user.agent.post(`${API}/events/${event.id}/reservations`);
  if (key) req.set('Idempotency-Key', key);
  return req.send(body);
};
const act = (user, id, action) => user.agent.post(`${API}/reservations/${id}/${action}`);
const read = (user, id) => user.agent.get(`${API}/reservations/${id}`);

/** A new event with `seat('A-A-1')` → id. Stalls: A-A-1…4, A-B-1…4. Pit P: 3 places. */
async function newEventWithSeats(overrides) {
  const event = await makeEvent(organizer.agent, overrides);
  const { body } = await request(app).get(`${API}/events/${event.id}/seats`);
  const ids = new Map(body.seats.map((s) => [`${s.sectionId}-${s.rowLabel}-${s.seatNumber}`, s.id]));
  return { ...event, seat: (key) => ids.get(key) };
}
async function held(user, event, body = anyPlaces(1)) {
  const res = await hold(user, event, body);
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body.reservation;
}
const seatStates = async (event) => {
  const { body } = await request(app).get(`${API}/events/${event.id}/seats`);
  return Object.fromEntries(body.seats.map((s) => [`${s.sectionId}-${s.rowLabel}-${s.seatNumber}`, s.state]));
};
const freePlaces = async (event) => {
  const { body } = await request(app).get(`${API}/events/${event.id}/seats`);
  return Object.fromEntries(body.sections.map(({ id, available }) => [id, available]));
};
const refusal = (res) => [res.status, res.body.error?.code];
const lastEntry = async (targetId) => (await auditEntries(db, targetId)).at(-1);
const paymentsOf = (reservationId) =>
  rows(db, 'SELECT status FROM payments WHERE reservation_id = :reservationId ORDER BY created_at', { reservationId });

describe('authorization matrix: reservations', () => {
  it('guests get 401 everywhere', async () => {
    const id = randomUUID();
    const guest = { agent: request(app) };
    for (const res of [
      await hold(guest, { id }, anyPlaces(1)),
      await act(guest, id, 'confirm'),
      await act(guest, id, 'cancel'),
      await read(guest, id),
      await guest.agent.get(`${API}/reservations`),
    ]) {
      expect(refusal(res)).toEqual([401, 'UNAUTHENTICATED']);
    }
  });

  it('W2.4, INV-6: somebody else gets 404 for everything, and the attempt is recorded', async () => {
    const [owner, stranger] = await Promise.all([newUser(), newUser()]);
    const event = await newEventWithSeats();
    const { id } = await held(owner, event);
    for (const user of [stranger, otherOrganizer]) {
      expect(refusal(await read(user, id))).toEqual([404, 'NOT_FOUND']);
      expect(refusal(await act(user, id, 'confirm'))).toEqual([404, 'NOT_FOUND']);
      expect(refusal(await act(user, id, 'cancel'))).toEqual([404, 'NOT_FOUND']);
      expect(await lastEntry(id)).toMatchObject({
        actor_id: user.id,
        action: 'RESERVATION_CANCELLED',
        outcome: 'REJECTED',
        reason: 'NOT_FOUND',
      });
    }
    expect((await read(owner, id)).body.reservation.status).toBe('HELD');
  });

  it('FR-R5: the organizer of the event and admins may cancel, but not confirm', async () => {
    const owner = await newUser();
    const event = await newEventWithSeats();
    for (const staff of [organizer, admin]) {
      const { id } = await held(owner, event);
      expect(refusal(await act(staff, id, 'confirm'))).toEqual([403, 'FORBIDDEN']);
      expect((await act(staff, id, 'cancel')).body.reservation.status).toBe('CANCELLED');
      expect((await lastEntry(id)).details).toEqual({ before: 'HELD', after: 'CANCELLED', by: 'staff' });
    }
  });
});

describe('FR-R1: holding', () => {
  it('W1.1: holds chosen seats and places together, for five minutes', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const res = await hold(user, event, {
      seatIds: [event.seat('A-B-2'), event.seat('A-A-4')],
      places: [{ sectionId: 'P', quantity: 2 }],
    });

    expect(res.status).toBe(201);
    const { reservation } = res.body;
    expect(res.headers.location).toBe(`${API}/reservations/${reservation.id}`);
    expect(reservation).toMatchObject({
      status: 'HELD',
      secondsLeft: 300,
      totalCents: 2 * 5000 + 2 * 3000,
      canCancel: true,
      refund: null,
      event: { id: event.id, status: 'PUBLISHED' },
    });
    expect(reservation.seats.map((s) => [s.sectionName, s.rowLabel, s.seatNumber, s.code])).toEqual([
      ['Stalls', 'A', 4, null],
      ['Stalls', 'B', 2, null],
      ['Pit', '', 1, null],
      ['Pit', '', 2, null],
    ]);
    expect(await freePlaces(event)).toEqual({ A: 6, P: 1 });
    expect(await seatStates(event)).toMatchObject({ 'A-A-4': 'HELD', 'A-B-2': 'HELD', 'A-A-1': 'FREE' });
    expect(await lastEntry(reservation.id)).toMatchObject({
      actor_id: user.id,
      action: 'HOLD_CREATED',
      outcome: 'SUCCESS',
      request_id: res.headers['x-request-id'],
      details: { after: 'HELD', seats: ['A-B-2', 'A-A-4', 'P-1', 'P-2'], totalCents: 16000 },
    });
    await assertInvariants(db, event.id);
  });

  it('best available gives the first free seats in reading order, besides the chosen ones', async () => {
    const event = await newEventWithSeats();
    await held(await newUser(), event, seatsOnly(event.seat('A-A-1')));
    const { seats } = await held(await newUser(), event, {
      seatIds: [event.seat('A-A-2')],
      places: [{ sectionId: 'A', quantity: 3 }],
    });
    expect(seats.map((s) => `${s.rowLabel}${s.seatNumber}`)).toEqual(['A2', 'A3', 'A4', 'B1']);
  });

  it('W1.2: too few places left: nothing is held, and the refusal is recorded', async () => {
    const event = await newEventWithSeats();
    await held(await newUser(), event, anyPlaces(2, 'P'));
    const res = await hold(await newUser(), event, { seatIds: [event.seat('A-A-1')], places: anyPlaces(2, 'P').places });
    expect(refusal(res)).toEqual([409, 'INSUFFICIENT_CAPACITY']);
    expect(res.body.error.message).toBe('Pit has only 1 left');
    expect(await freePlaces(event)).toEqual({ A: 8, P: 1 });
    expect(await lastEntry(event.id)).toMatchObject({
      action: 'HOLD_CREATED',
      outcome: 'REJECTED',
      reason: 'INSUFFICIENT_CAPACITY',
    });
    await assertInvariants(db, event.id);
  });

  it('W1.2b: one taken seat refuses the whole request and names the seat', async () => {
    const event = await newEventWithSeats();
    await held(await newUser(), event, seatsOnly(event.seat('A-B-3')));
    const res = await hold(await newUser(), event, seatsOnly(event.seat('A-B-2'), event.seat('A-B-3')));
    expect(refusal(res)).toEqual([409, 'SEAT_UNAVAILABLE']);
    expect(res.body.error.details).toEqual([{ field: 'body.seatIds', issue: 'Seat A-B-3 is no longer free' }]);
    expect((await seatStates(event))['A-B-2']).toBe('FREE');
  });

  it('W1.6: invalid requests', async () => {
    const user = await newUser();
    const [event, other] = [await newEventWithSeats(), await newEventWithSeats()];
    for (const body of [
      {},
      anyPlaces(21),
      seatsOnly('nope'),
      seatsOnly(randomUUID()),
      seatsOnly(other.seat('A-A-1')), // INV-2: a seat of another event
      anyPlaces(1, 'Z'),
      { ...anyPlaces(1), userId: admin.id },
    ]) {
      const res = await hold(user, event, body);
      expect(refusal(res), JSON.stringify(body)).toEqual([400, 'VALIDATION_ERROR']);
      expect(res.body.error.details.length).toBeGreaterThan(0);
    }
    expect((await hold(user, event, anyPlaces(1), 'a key with spaces')).status).toBe(400);
    expect((await user.agent.get(`${API}/reservations`)).body.total).toBe(0);
  });

  it('only published events that have not started can be reserved', async () => {
    const user = await newUser();
    const draft = await makeEvent(organizer.agent, { publish: false });
    const cancelled = await newEventWithSeats();
    await organizer.agent.post(`${API}/events/${cancelled.id}/cancel`);
    const started = await newEventWithSeats();
    await exec(db, 'UPDATE events SET starts_at = :now WHERE id = :id', { id: started.id, now: clock.now() });

    expect(refusal(await hold(user, { id: randomUUID() }, anyPlaces(1)))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await hold(organizer, draft, anyPlaces(1)))).toEqual([404, 'NOT_FOUND']);
    expect(refusal(await hold(user, cancelled, anyPlaces(1)))).toEqual([409, 'INVALID_TRANSITION']);
    expect(refusal(await hold(user, started, anyPlaces(1)))).toEqual([409, 'INVALID_TRANSITION']);
  });

  it('FR-R2: two holds at a time; one that ran out no longer counts', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    await held(user, event);
    clock.advance(200);
    await held(user, event);
    expect(refusal(await hold(user, event, anyPlaces(1)))).toEqual([409, 'HOLD_LIMIT_REACHED']);
    clock.advance(100); // the first one is over now
    expect((await hold(user, event, anyPlaces(1))).status).toBe(201);
    await assertInvariants(db, event.id);
  });

  it('FR-R6: the same Idempotency-Key returns the same hold', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const first = await hold(user, event, anyPlaces(2), 'key-1');
    const again = await hold(user, event, anyPlaces(2), 'key-1');
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.reservation.id).toBe(first.body.reservation.id);
    expect((await freePlaces(event)).A).toBe(6);
    expect((await hold(user, await newEventWithSeats(), anyPlaces(1), 'key-1')).status).toBe(400);
    // Keys belong to their user.
    expect((await hold(await newUser(), event, anyPlaces(1), 'key-1')).status).toBe(201);
  });

  it('limits how often one user may ask', async () => {
    const limited = buildTestApp({ sequelize: db, env: { MAX_HOLD_REQUESTS_PER_MINUTE: '2' } });
    const [a, b] = await Promise.all([signUp({ app: limited.app, db }), signUp({ app: limited.app, db })]);
    const event = { id: randomUUID() };
    expect((await hold(a, event, anyPlaces(1))).status).toBe(404);
    expect((await hold(a, event, anyPlaces(1))).status).toBe(404);
    expect(refusal(await hold(a, event, anyPlaces(1)))).toEqual([429, 'RATE_LIMITED']);
    expect((await hold(b, event, anyPlaces(1))).status).toBe(404);
  });
});

describe('FR-R2: seats per reservation', () => {
  it('up to 20, chosen seats and standing places counted together', async () => {
    const user = await newUser();
    const event = await publishEvent({ db, services }, { layout: oneRow(25) });
    const seats = (n) => seatsOnly(...Array.from({ length: n }, (_, i) => event.seat(`A-A-${i + 1}`)));
    expect(refusal(await hold(user, event, { ...seats(20), places: anyPlaces(1).places }))).toEqual([400, 'VALIDATION_ERROR']);
    const { id } = await held(user, event, { ...seats(18), places: anyPlaces(2).places });
    const { reservation } = (await act(user, id, 'confirm')).body;
    expect(reservation.seats.filter(({ code }) => code)).toHaveLength(20);
    expect((await user.agent.get(`${API}/events/${event.id}`)).body.event.maxSeatsPerReservation).toBe(20);
    await assertInvariants(db, event.id);
  });
});

describe('FR-R3: confirming', () => {
  it('W1.3, W1.5: pays once, issues tickets with codes, and may be repeated', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event, anyPlaces(3));

    const res = await act(user, id, 'confirm');
    expect(res.status).toBe(200);
    expect(res.body.reservation).toMatchObject({ status: 'CONFIRMED', secondsLeft: null, canCancel: true });
    const codes = res.body.reservation.seats.map(({ code }) => code);
    expect(new Set(codes).size).toBe(3);
    expect(codes.every((code) => /^[0-9a-f]{32}$/.test(code))).toBe(true);

    const again = await act(user, id, 'confirm');
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    expect(await paymentsOf(id)).toEqual([{ status: 'SUCCEEDED' }]);
    expect((await seatStates(event))['A-A-1']).toBe('TAKEN');

    const log = await rows(db, 'SELECT action FROM audit_log WHERE reservation_id = :id ORDER BY id', { id });
    expect(log.map(({ action }) => action)).toEqual([
      'HOLD_CREATED',
      'PAYMENT_REQUESTED',
      'PAYMENT_SUCCEEDED',
      'RESERVATION_CONFIRMED',
      'TICKET_ISSUED',
      'TICKET_ISSUED',
      'TICKET_ISSUED',
    ]);
    await assertInvariants(db, event.id);
  });

  it('W1.4, FR-R4: a hold that ran out cannot be confirmed, though nothing has swept it', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event, anyPlaces(2));
    clock.advance(300);
    expect((await read(user, id)).body.reservation).toMatchObject({ status: 'EXPIRED', secondsLeft: null });

    expect(refusal(await act(user, id, 'confirm'))).toEqual([409, 'HOLD_EXPIRED']);
    expect(await paymentsOf(id)).toEqual([]);
    expect((await freePlaces(event)).A).toBe(8);
    // Both the refusal and the expiry are on record, the latter as the system's doing.
    expect((await auditEntries(db, id)).slice(-2)).toMatchObject([
      { action: 'RESERVATION_CONFIRMED', outcome: 'REJECTED', reason: 'HOLD_EXPIRED', actor_type: 'USER' },
      { action: 'HOLD_EXPIRED', outcome: 'SUCCESS', actor_type: 'SYSTEM', actor_id: null },
    ]);
    await assertInvariants(db, event.id);
  });

  it('a free event needs no payment', async () => {
    const user = await newUser();
    const layout = tinyLayout();
    for (const section of layout.sections) section.price = 0;
    const event = await newEventWithSeats({ layout });
    const { id } = await held(user, event);
    expect((await act(user, id, 'confirm')).body.reservation.status).toBe('CONFIRMED');
    expect(await paymentsOf(id)).toEqual([]);
  });

  it('a declined payment keeps the hold; trying again works', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event);
    payments.next('DECLINE');
    expect(refusal(await act(user, id, 'confirm'))).toEqual([422, 'PAYMENT_FAILED']);
    expect((await read(user, id)).body.reservation.status).toBe('HELD');
    expect((await act(user, id, 'confirm')).status).toBe(200);
    expect(await paymentsOf(id)).toEqual([{ status: 'FAILED' }, { status: 'SUCCEEDED' }]);
    await assertInvariants(db, event.id);
  });

  it('no answer from the provider: the next attempt finds the same payment, charged once', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event);
    const before = payments.charges.size;
    payments.next('NO_ANSWER', 'NO_ANSWER', 'NO_ANSWER');
    expect(refusal(await act(user, id, 'confirm'))).toEqual([503, 'SERVICE_UNAVAILABLE']);
    expect((await act(user, id, 'confirm')).status).toBe(200);
    expect(await paymentsOf(id)).toEqual([{ status: 'SUCCEEDED' }]);
    expect(payments.charges.size).toBe(before + 1);
    await assertInvariants(db, event.id);
  });

  it.each([
    ['runs out', async () => clock.advance(300), 'HOLD_EXPIRED', 'EXPIRED'],
    ['is cancelled', async (user, id) => act(user, id, 'cancel'), 'INVALID_TRANSITION', 'CANCELLED'],
  ])('a hold that %s while paying: no tickets, money back', async (_name, meanwhile, code, status) => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event);
    payments.next(() => meanwhile(user, id));
    expect(refusal(await act(user, id, 'confirm'))).toEqual([409, code]);
    expect((await read(user, id)).body.reservation).toMatchObject({ status, refund: 'DONE' });
    expect(await paymentsOf(id)).toEqual([{ status: 'REFUNDED' }]);
    expect((await freePlaces(event)).A).toBe(8);
    await assertInvariants(db, event.id);
  });
});

describe('FR-R3: paying by card, in a form of the payment provider', () => {
  const cardForm = { publishableKey: 'pk_test_x' };
  let shop;
  beforeAll(() => {
    shop = buildTestApp({ sequelize: db, cardForm });
  });
  const pay = (user, id, body) => user.agent.post(`${API}/reservations/${id}/confirm`).send(body);
  const checkout = async (overrides) => {
    const user = await signUp({ app: shop.app, db });
    const event = await newEventWithSeats(overrides);
    return { user, event, id: (await held(user, event)).id };
  };

  it('tells the page which form to show, and passes the card on without keeping it', async () => {
    const { user, event, id } = await checkout();
    expect((await read(user, id)).body.cardForm).toEqual(cardForm);
    const seen = vi.spyOn(shop.payments, 'createPayment');
    expect((await pay(user, id, { cardToken: 'ctoken_abc' })).body.reservation.status).toBe('CONFIRMED');
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ cardToken: 'ctoken_abc', reservationId: id }));
    expect(JSON.stringify(await rows(db, 'SELECT * FROM audit_log WHERE reservation_id = :id', { id }))).not.toContain('ctoken');
    await assertInvariants(db, event.id);
  });

  it.each([[{}], [{ cardToken: '4242424242424242' }], [{ cardToken: 'ctoken_a', amount: 1 }]])(
    'refuses %j before any payment is stored',
    async (body) => {
      const { user, id } = await checkout();
      expect(refusal(await pay(user, id, body))).toEqual([400, 'VALIDATION_ERROR']);
      expect(await paymentsOf(id)).toEqual([]);
      expect((await read(user, id)).body.reservation.status).toBe('HELD');
    },
  );

  it.each([
    ['NEEDS_BANK', /confirmation by the bank/],
    ['AMOUNT_TOO_SMALL', /too small/],
  ])('says why a card was refused: %s', async (reason, message) => {
    const { user, id } = await checkout();
    vi.spyOn(shop.payments, 'createPayment').mockResolvedValueOnce({ status: 'FAILED', providerRef: null, reason });
    const res = await pay(user, id, { cardToken: 'ctoken_abc' });
    expect(refusal(res)).toEqual([422, 'PAYMENT_FAILED']);
    expect(res.body.error.message).toMatch(message);
    const [failed] = await rows(db, "SELECT reason FROM audit_log WHERE reservation_id = :id AND action = 'PAYMENT_FAILED'", { id });
    expect(failed.reason).toBe(reason);
  });
});

describe('FR-R5: cancelling', () => {
  it('W2.1: a cancelled hold frees its seats at once; repeating changes nothing', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event, anyPlaces(4));
    const res = await act(user, id, 'cancel');
    expect(res.body.reservation).toMatchObject({ status: 'CANCELLED', canCancel: false, refund: null });
    expect((await freePlaces(event)).A).toBe(8);
    expect((await act(user, id, 'cancel')).body).toEqual(res.body);
    expect(refusal(await act(user, id, 'confirm'))).toEqual([409, 'INVALID_TRANSITION']);
    await assertInvariants(db, event.id);
  });

  it('W2.2: cancelled tickets free their seats, hide their codes and are refunded once', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event, anyPlaces(2));
    await act(user, id, 'confirm');
    const before = payments.refunds.size;
    const { reservation } = (await act(user, id, 'cancel')).body;
    expect(reservation).toMatchObject({ status: 'CANCELLED', refund: 'DONE' });
    expect(reservation.seats.map(({ code }) => code)).toEqual([null, null]);
    await act(user, id, 'cancel');
    expect(payments.refunds.size).toBe(before + 1);
    expect((await freePlaces(event)).A).toBe(8);
    await assertInvariants(db, event.id);
  });

  it('W2.3: too late for the owner, not for the organizer', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event);
    await act(user, id, 'confirm');
    const startsAt = new Date(clock.now().getTime() + 24 * 3_600_000);
    await exec(db, 'UPDATE events SET starts_at = :startsAt WHERE id = :id', { id: event.id, startsAt });

    expect((await read(user, id)).body.reservation.canCancel).toBe(false);
    expect(refusal(await act(user, id, 'cancel'))).toEqual([409, 'CANCELLATION_CLOSED']);
    expect((await read(user, id)).body.reservation.status).toBe('CONFIRMED');
    expect((await act(organizer, id, 'cancel')).status).toBe(200);
  });

  it('a hold that ran out cannot be cancelled any more', async () => {
    const user = await newUser();
    const { id } = await held(user, await newEventWithSeats());
    clock.advance(300);
    expect(refusal(await act(user, id, 'cancel'))).toEqual([409, 'HOLD_EXPIRED']);
  });

  it('a refund that fails is on record, shown as pending, and done by the sweeper', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event);
    await act(user, id, 'confirm');
    payments.next('DECLINE');
    expect((await act(user, id, 'cancel')).body.reservation).toMatchObject({ status: 'CANCELLED', refund: 'PENDING' });
    const failed = await rows(
      db,
      `SELECT action FROM audit_log WHERE reservation_id = :id AND outcome = 'FAILED'`,
      { id },
    );
    expect(failed).toEqual([{ action: 'PAYMENT_REFUNDED' }]);
    expect(await services.reservations.sweep()).toMatchObject({ refunded: 1, failed: 0 });
    expect((await read(user, id)).body.reservation.refund).toBe('DONE');
    await assertInvariants(db, event.id);
  });
});

describe('sweeper', () => {
  it('stores overdue expiries once and leaves other holds alone', async () => {
    await services.reservations.sweep();
    const [a, b] = await Promise.all([newUser(), newUser()]);
    const event = await newEventWithSeats();
    const old = await held(a, event);
    clock.advance(299);
    const fresh = await held(b, event);
    expect((await services.reservations.sweep()).expired).toBe(0);
    clock.advance(1);
    expect((await services.reservations.sweep()).expired).toBe(1);
    expect((await services.reservations.sweep()).expired).toBe(0);
    const stored = await rows(db, 'SELECT id, status FROM reservations WHERE event_id = :id', { id: event.id });
    expect(stored.find(({ id }) => id === old.id).status).toBe('EXPIRED');
    expect(stored.find(({ id }) => id === fresh.id).status).toBe('HELD');
    await assertInvariants(db, event.id);
  });

  it('refunds the tickets of a cancelled event', async () => {
    const user = await newUser();
    const event = await newEventWithSeats();
    const { id } = await held(user, event);
    await act(user, id, 'confirm');
    await organizer.agent.post(`${API}/events/${event.id}/cancel`);
    expect((await read(user, id)).body.reservation).toMatchObject({ status: 'CANCELLED', refund: 'PENDING' });
    await services.reservations.sweep();
    expect((await read(user, id)).body.reservation.refund).toBe('DONE');
    await assertInvariants(db, event.id);
  });

  it.each([
    ['went through is refunded', 'NO_ANSWER', 'REFUNDED'],
    ['never arrived is closed', 'UNREACHABLE', 'FAILED'],
  ])('an abandoned payment that %s', async (_name, behaviour, status) => {
    const user = await newUser();
    const { id } = await held(user, await newEventWithSeats());
    payments.next(behaviour, behaviour, behaviour);
    expect((await act(user, id, 'confirm')).status).toBe(503);
    clock.advance(300);
    await services.reservations.sweep();
    expect(await paymentsOf(id)).toEqual([{ status }]);
  });
});

describe('FR-T2: own reservations', () => {
  it('lists only the caller’s, by status and page, with overdue holds as expired', async () => {
    const [user, other] = await Promise.all([newUser(), newUser()]);
    const event = await newEventWithSeats();
    const first = await held(user, event, anyPlaces(2));
    clock.advance(300);
    const second = await held(user, event);
    await act(user, second.id, 'confirm');
    const third = await held(user, event);
    await held(other, event);

    const list = async (query) => (await user.agent.get(`${API}/reservations`).query(query)).body;
    const all = await list({});
    expect(all).toMatchObject({ page: 1, total: 3 });
    expect(new Set(all.data.map(({ id }) => id))).toEqual(new Set([first.id, second.id, third.id]));
    expect(all.data.find(({ id }) => id === first.id)).toMatchObject({
      status: 'EXPIRED',
      seatCount: 2,
      totalCents: 10000,
      event: { id: event.id, title: event.title },
    });
    expect((await list({ status: 'EXPIRED' })).data.map(({ id }) => id)).toEqual([first.id]);
    expect((await list({ status: 'HELD' })).data.map(({ id }) => id)).toEqual([third.id]);
    expect(await list({ pageSize: 2, page: 2, sort: 'startsAt', order: 'asc' })).toMatchObject({ total: 3, data: [{}] });
    expect((await user.agent.get(`${API}/reservations`).query({ status: 'GONE' })).status).toBe(400);
  });
});
