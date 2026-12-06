import { AppError } from './errors.js';
import { canManageEvent } from './events.js';

const HOUR = 3_600_000;

/**
 * What a person may do with a reservation in each status (requirements §6).
 * The fourth transition, HELD → EXPIRED, belongs to the clock: see
 * `reservationStatus`.
 */
const TRANSITIONS = Object.freeze({
  confirm: { from: ['HELD'], to: 'CONFIRMED', by: ['owner'], refusal: 'cannot be confirmed' },
  cancel: { from: ['HELD', 'CONFIRMED'], to: 'CANCELLED', by: ['owner', 'staff'], refusal: 'cannot be cancelled' },
});

/**
 * A hold counts as EXPIRED from `expiresAt` on, even if nothing has stored that
 * yet (FR-R4).
 *
 * @param {{ status: string, expiresAt: Date }} reservation
 * @param {Date} now
 * @returns {'HELD' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED'}
 */
export function reservationStatus({ status, expiresAt }, now) {
  return status === 'HELD' && expiresAt <= now ? 'EXPIRED' : status;
}

/**
 * What the actor is to a reservation: its `owner`, `staff` (an admin, or the
 * organizer of the event), both, or nothing.
 *
 * @param {{ id: string, role: string }} actor
 * @param {{ userId: string }} reservation
 * @param {{ organizerId: string }} event
 * @returns {Array<'owner' | 'staff'>}
 */
export function relationsTo(actor, reservation, event) {
  const relations = [];
  if (actor.id === reservation.userId) relations.push('owner');
  if (canManageEvent(actor, event)) relations.push('staff');
  return relations;
}

/** Until when the owner may cancel a confirmed reservation (FR-R5). */
export const cancellableUntil = (event, cutoffHours) => new Date(event.startsAt.getTime() - cutoffHours * HOUR);

/**
 * Decides whether an action is allowed now.
 *
 * @param {keyof typeof TRANSITIONS} action
 * @param {{ status: string, expiresAt: Date }} reservation
 * @param {{ relations: string[], event: { startsAt: Date }, now: Date, cutoffHours: number }} context
 * @returns {string | null} The new status, or `null` if the reservation already
 *   has it: repeating a request is not an error (FR-R6).
 * @throws {AppError} `FORBIDDEN`, `HOLD_EXPIRED`, `INVALID_TRANSITION`, `CANCELLATION_CLOSED`
 */
export function assertReservationAction(action, reservation, { relations, event, now, cutoffHours }) {
  const { from, to, by, refusal } = TRANSITIONS[action];
  if (!relations.some((relation) => by.includes(relation))) {
    throw new AppError('FORBIDDEN', 'Only the person who made this reservation can do that');
  }

  const status = reservationStatus(reservation, now);
  if (status === to) return null;
  if (status === 'EXPIRED') {
    throw new AppError('HOLD_EXPIRED', 'The time to confirm has passed and the seats were released');
  }
  if (!from.includes(status)) {
    throw new AppError('INVALID_TRANSITION', `This reservation is ${status.toLowerCase()} and ${refusal}`);
  }

  // Giving back a hold is always fine; everything else ends when the event starts.
  if (action === 'cancel' && status === 'HELD') return to;
  if (event.startsAt <= now) {
    throw new AppError('INVALID_TRANSITION', `The event has started, so the reservation ${refusal}`);
  }
  if (action === 'cancel' && !relations.includes('staff') && now >= cancellableUntil(event, cutoffHours)) {
    throw new AppError('CANCELLATION_CLOSED', `Tickets can be cancelled up to ${cutoffHours} hours before the event`);
  }
  return to;
}
