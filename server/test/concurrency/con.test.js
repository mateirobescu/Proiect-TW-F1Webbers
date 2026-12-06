// Package CON: the scenarios of docs/testing.md §6.2, on a real database.
// Requests really overlap: each runs on its own connection.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp } from '../helpers/accounts.js';
import { openDatabase, rows } from '../helpers/db.js';
import { anyPlaces, assertInvariants, makeActors, oneRow, publishEvent, race, seatsOnly, tally } from '../helpers/reservations.js';
import { buildTestApp } from '../helpers/testApp.js';

/** Races depend on luck, so the short ones are repeated. */
const REPEAT = Number(process.env.CON_REPEAT ?? 20);
const times = (n) => Array.from({ length: n }, (_, i) => i);

let db;
let app;
let clock;
let payments;
let services;

beforeAll(() => {
  db = openDatabase({ poolMax: 30 });
  const env = { LOGIN_MAX_FAILURES: '1000' };
  ({ app, clock, payments, services } = buildTestApp({ sequelize: db, env }));
});
afterAll(() => db.close());

const newEvent = (seats) => publishEvent({ db, services }, { layout: oneRow(seats) });
const holdAs = (ctx, event, request, key) => () => services.reservations.hold(ctx, event.id, request, key);
const confirmAs = (ctx, id) => () => services.reservations.confirm(ctx, id);
const cancelAs = (ctx, id) => () => services.reservations.cancel(ctx, id);
const sweep = () => services.reservations.sweep();
const statusOf = async (id) => (await rows(db, 'SELECT status FROM reservations WHERE id = :id', { id }))[0].status;
const liveTickets = async (event) =>
  (
    await rows(
      db,
      `SELECT count(*)::int AS n FROM tickets WHERE event_id = :id AND status IN ('HELD', 'VALID')`,
      { id: event.id },
    )
  )[0].n;

describe('holds against each other', () => {
  it('CON-1: 25 requests over HTTP for 10 seats: 10 × 201, 15 × 409', async () => {
    const event = await newEvent(10);
    const users = await Promise.all(times(25).map(() => signUp({ app, db })));
    const answers = await Promise.all(
      users.map(({ agent }) => agent.post(`/api/v1/events/${event.id}/reservations`).send(anyPlaces(1))),
    );
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(10);
    const refused = answers.filter(({ status }) => status === 409);
    expect(refused).toHaveLength(15);
    expect(new Set(refused.map(({ body }) => body.error.code))).toEqual(new Set(['INSUFFICIENT_CAPACITY']));
    expect(await liveTickets(event)).toBe(10);
    await assertInvariants(db, event.id);
  });

  it('CON-1b: 20 requests for 2 of 15 seats: 7 succeed, 1 seat is left, nobody is refused too early', async () => {
    const users = await makeActors(db, 20);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(15);
      const results = await race(users.map((user) => holdAs(user, event, anyPlaces(2))));
      expect(tally(results)).toEqual({ ok: 7, INSUFFICIENT_CAPACITY: 13 });
      expect(await liveTickets(event)).toBe(14);
      await assertInvariants(db, event.id);
      clock.advance(300); // frees the users for the next round
    }
  });

  it('CON-1c: 20 requests for 20 of 90 seats, the most one may ask for: 4 succeed', async () => {
    const users = await makeActors(db, 20);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(90);
      const results = await race(users.map((user) => holdAs(user, event, anyPlaces(20))));
      expect(tally(results)).toEqual({ ok: 4, INSUFFICIENT_CAPACITY: 16 });
      expect(await liveTickets(event)).toBe(80);
      await assertInvariants(db, event.id);
      clock.advance(300);
    }
  });

  it('CON-2: 25 requests for the same seat: exactly one wins', async () => {
    const users = await makeActors(db, 25);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(3);
      const results = await race(users.map((user) => holdAs(user, event, seatsOnly(event.seat('A-A-2')))));
      expect(tally(results)).toEqual({ ok: 1, SEAT_UNAVAILABLE: 24 });
      expect(await liveTickets(event)).toBe(1);
      await assertInvariants(db, event.id);
      clock.advance(300);
    }
  });

  it('CON-3: overlapping pairs in every order: no deadlock, no half reservations', async () => {
    const users = await makeActors(db, 24);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(3);
      const [a, b, c] = ['A-A-1', 'A-A-2', 'A-A-3'].map(event.seat);
      const pairs = [[a, b], [b, c], [c, a], [b, a], [c, b], [a, c]];
      const results = await race(users.map((user, i) => holdAs(user, event, seatsOnly(...pairs[i % 6]))));
      expect(tally(results)).toEqual({ ok: 1, SEAT_UNAVAILABLE: 23 });
      expect(await liveTickets(event)).toBe(2);
      await assertInvariants(db, event.id);
      clock.advance(300);
    }
  });

  it('CON-3b: chosen seats mixed with best available in the same section: no deadlock', async () => {
    const users = await makeActors(db, 24);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(20);
      const mixed = (i) => ({ seatIds: [event.seat(`A-A-${20 - (i % 20)}`)], places: anyPlaces(1 + (i % 3)).places });
      const results = await race(users.map((user, i) => holdAs(user, event, mixed(i))));
      expect(Object.keys(tally(results)).sort()).toEqual(expect.arrayContaining(['ok']));
      await assertInvariants(db, event.id);
      clock.advance(300);
    }
  });

  it('CON-4: one user, 6 holds at once: the limit of 2 stands', async () => {
    const event = await newEvent(6);
    const [user] = await makeActors(db, 1);
    const results = await race(times(6).map((i) => holdAs(user, event, seatsOnly(event.seat(`A-A-${i + 1}`)))));
    expect(tally(results)).toEqual({ ok: 2, HOLD_LIMIT_REACHED: 4 });
    await assertInvariants(db, event.id);
  });

  it('CON-7: a hold that ran out but was never swept does not block the seat', async () => {
    const event = await newEvent(1);
    const users = await makeActors(db, 21);
    const old = await holdAs(users[0], event, anyPlaces(1))();
    clock.advance(300);
    const results = await race(users.slice(1).map((user) => holdAs(user, event, seatsOnly(event.seat('A-A-1')))));
    expect(tally(results)).toEqual({ ok: 1, SEAT_UNAVAILABLE: 19 });
    expect(await statusOf(old.reservation.id)).toBe('EXPIRED');
    const log = await rows(
      db,
      `SELECT action, actor_type FROM audit_log
        WHERE event_id = :id AND outcome = 'SUCCESS' AND target_type = 'reservation' ORDER BY id`,
      { id: event.id },
    );
    expect(log).toEqual([
      { action: 'HOLD_CREATED', actor_type: 'USER' },
      { action: 'HOLD_EXPIRED', actor_type: 'SYSTEM' },
      { action: 'HOLD_CREATED', actor_type: 'USER' },
    ]);
    await assertInvariants(db, event.id);
  });

  it('CON-11: one seat left, 25 users: exactly one gets it', async () => {
    const users = await makeActors(db, 26);
    const event = await newEvent(5);
    await holdAs(users[25], event, anyPlaces(4))();
    const results = await race(users.slice(0, 25).map((user) => holdAs(user, event, anyPlaces(1))));
    expect(tally(results)).toEqual({ ok: 1, INSUFFICIENT_CAPACITY: 24 });
    await assertInvariants(db, event.id);
  });

  it('CON-12: the same request 10 times with one key: one hold, 10 equal answers', async () => {
    const event = await newEvent(5);
    const [user] = await makeActors(db, 1);
    const results = await race(times(10).map(() => holdAs(user, event, seatsOnly(event.seat('A-A-1')), 'same-key')));
    expect(tally(results)).toEqual({ ok: 10 });
    expect(new Set(results.map(({ value }) => value.reservation.id)).size).toBe(1);
    expect(results.filter(({ value }) => value.created)).toHaveLength(1);
    await assertInvariants(db, event.id);
  });
});

describe('confirming against expiry and cancellation', () => {
  /** One hold per round, on its own event. */
  async function round() {
    const [user] = await makeActors(db, 1);
    const event = await newEvent(2);
    const { reservation } = await holdAs(user, event, anyPlaces(2))();
    return { user, event, id: reservation.id };
  }

  it('CON-5: confirm against expiry: exactly one happens, and the money follows', async () => {
    const outcomes = { CONFIRMED: 0, EXPIRED: 0 };
    // Time runs out after `wait` ms. Each round moves it towards the side that lost,
    // so the two keep meeting, however fast this computer is.
    let wait = 4;
    for (const _ of times(REPEAT * 2)) {
      const { user, event, id } = await round();
      clock.advance(299);
      const tick = async () => {
        await new Promise((resolve) => setTimeout(resolve, wait));
        clock.advance(1);
        return sweep();
      };
      const [confirmed] = await race([confirmAs(user, id), tick, sweep]);
      const status = await statusOf(id);
      outcomes[status] += 1;
      wait = status === 'EXPIRED' ? wait + 3 : Math.max(0, wait - 2);
      if (status === 'CONFIRMED') expect(confirmed.status).toBe('fulfilled');
      else expect(confirmed.reason.code).toBe('HOLD_EXPIRED');
      expect(await liveTickets(event)).toBe(status === 'CONFIRMED' ? 2 : 0);
      await assertInvariants(db, event.id);
    }
    // Both sides must win sometimes, or this proves nothing about the race.
    expect(outcomes.CONFIRMED).toBeGreaterThan(0);
    expect(outcomes.EXPIRED).toBeGreaterThan(0);
  });

  it('CON-6: the same confirmation 10 times at once: one payment, one set of tickets', async () => {
    for (const _ of times(REPEAT)) {
      const { user, event, id } = await round();
      const before = payments.charges.size;
      const results = await race(times(10).map(() => confirmAs(user, id)));
      expect(tally(results)).toEqual({ ok: 10 });
      expect(new Set(results.map(({ value }) => JSON.stringify(value))).size).toBe(1);
      expect(payments.charges.size).toBe(before + 1);
      expect(await liveTickets(event)).toBe(2);
      await assertInvariants(db, event.id);
    }
  });

  it('CON-8: two sweepers and new holds at once: every expiry is stored once', async () => {
    const event = await newEvent(60);
    const users = await makeActors(db, 40);
    await Promise.all(users.slice(0, 20).map((user) => holdAs(user, event, anyPlaces(3))()));
    clock.advance(300);
    const results = await race([sweep, sweep, ...users.slice(20).map((user) => holdAs(user, event, anyPlaces(3)))]);
    expect(tally(results)).toEqual({ ok: 22 });
    expect(await liveTickets(event)).toBe(60);
    await assertInvariants(db, event.id);
  });

  it('CON-9: confirm against cancel: the end is cancelled or confirmed, never a mix', async () => {
    for (const i of times(REPEAT)) {
      const { user, event, id } = await round();
      const later = (job) => async () => {
        await new Promise((resolve) => setTimeout(resolve, i % 5));
        return job();
      };
      const [confirmed, cancelled] = await race([confirmAs(user, id), later(cancelAs(user, id))]);
      expect(cancelled.status).toBe('fulfilled');
      if (confirmed.status === 'rejected') expect(confirmed.reason.code).toBe('INVALID_TRANSITION');
      expect(await statusOf(id)).toBe('CANCELLED');
      expect(await liveTickets(event)).toBe(0);
      await assertInvariants(db, event.id);
    }
  });

  it('CON-10: cancelling the event against new holds: nobody keeps a seat', async () => {
    const users = await makeActors(db, 20);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(20);
      const holds = users.map((user) => holdAs(user, event, anyPlaces(1)));
      holds.splice(10, 0, () => services.events.cancel(event.organizer, event.id));
      const counts = tally(await race(holds));
      expect(counts.ok + (counts.INVALID_TRANSITION ?? 0)).toBe(21);
      expect(await liveTickets(event)).toBe(0);
      await assertInvariants(db, event.id);
      clock.advance(300);
    }
  });
});

describe('at the entrance', () => {
  const checkInAs = (ctx, event, code) => () => services.checkIns.checkIn(ctx, event.id, code);
  async function bought(user, event) {
    const { reservation } = await holdAs(user, event, anyPlaces(1))();
    const { seats } = await confirmAs(user, reservation.id)();
    return { id: reservation.id, code: seats[0].code };
  }

  it('CON-13: ten scanners read the same ticket at once: it lets one person in', async () => {
    const [user] = await makeActors(db, 1);
    for (const _ of times(REPEAT)) {
      const event = await newEvent(1);
      const { code } = await bought(user, event);
      const results = await race(times(10).map(() => checkInAs(event.organizer, event, code)));
      expect(tally(results)).toEqual({ ok: 1, TICKET_USED: 9 });
      await assertInvariants(db, event.id);
    }
  });

  it('CON-14: check-in against cancellation: used or paid back, never both', async () => {
    const [user] = await makeActors(db, 1);
    const seen = {};
    for (const round of times(REPEAT)) {
      const event = await newEvent(1);
      const { id, code } = await bought(user, event);
      const jobs = [checkInAs(event.organizer, event, code), cancelAs(user, id)];
      // Who starts first alternates, so that both ends happen.
      const outcome = tally(await race(round % 2 ? jobs : jobs.reverse()));
      const status = await statusOf(id);
      expect(outcome).toEqual(status === 'CONFIRMED' ? { ok: 1, INVALID_TRANSITION: 1 } : { ok: 1, TICKET_CANCELLED: 1 });
      seen[status] = true;
      await assertInvariants(db, event.id);
    }
    expect(Object.keys(seen).sort()).toEqual(['CANCELLED', 'CONFIRMED']);
  });
});
