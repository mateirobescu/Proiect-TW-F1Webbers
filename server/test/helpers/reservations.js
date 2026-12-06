import { expect } from 'vitest';
import { createUser } from './db.js';
import { newEvent } from './events.js';
import { brokenInvariants } from './invariants.js';

/** A layout with one seated row `A-A` of `seats` places. */
export const oneRow = (seats, price = 5000) => ({
  version: 1,
  sections: [{ id: 'A', name: 'Stalls', type: 'SEATED', price, rows: [{ label: 'A', seats, offset: 0 }] }],
});

/** `count` users, each as the context a request of theirs would have. */
export const makeActors = (db, count, role = 'ATTENDEE') =>
  Promise.all(Array.from({ length: count }, async () => ({ actor: { id: await createUser(db, { role }), role } })));

/** Publishes an event through the services. @returns {Promise<{ id: string, organizer: object, seat: (key: string) => string }>} */
export async function publishEvent({ db, services }, overrides = {}) {
  const [organizer] = await makeActors(db, 1, 'ORGANIZER');
  const { id } = await services.events.create(organizer, newEvent(overrides));
  await services.events.publish(organizer, id);
  const { seats } = await services.events.seats(null, id);
  const ids = new Map(seats.map((seat) => [`${seat.sectionId}-${seat.rowLabel}-${seat.seatNumber}`, seat.id]));
  return { id, organizer, seat: (key) => ids.get(key) };
}

export const seatsOnly = (...seatIds) => ({ seatIds, places: [] });
export const anyPlaces = (quantity, sectionId = 'A') => ({ seatIds: [], places: [{ sectionId, quantity }] });

/** Counts outcomes: `{ ok: 2, HOLD_LIMIT_REACHED: 4 }`. Anything that is not an expected refusal is rethrown. */
export function tally(results) {
  const counts = {};
  for (const { status, reason } of results) {
    if (status === 'rejected' && reason.name !== 'AppError') throw reason;
    const key = status === 'fulfilled' ? 'ok' : reason.code;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export const race = (jobs) => Promise.allSettled(jobs.map((job) => job()));

/** Asserts the invariants of docs/testing.md §6.1 for one event. */
export const assertInvariants = async (db, eventId) => expect(await brokenInvariants(db, eventId)).toEqual([]);
