import { AppError } from './errors.js';

/** What may be done with an event in each status (requirements §6). */
const TRANSITIONS = Object.freeze({
  edit: { from: ['DRAFT', 'PUBLISHED'], refusal: 'can no longer be edited' },
  delete: { from: ['DRAFT'], refusal: 'cannot be deleted' },
  publish: { from: ['DRAFT'], to: 'PUBLISHED', refusal: 'cannot be published' },
  cancel: { from: ['PUBLISHED'], to: 'CANCELLED', refusal: 'cannot be cancelled' },
  reserve: { from: ['PUBLISHED'], refusal: 'its seats cannot be reserved' },
});

/**
 * A published event is CLOSED from its start time on (FR-E5). This is derived
 * from the clock instead of stored, so it never waits for a background job.
 *
 * @param {{ status: string, startsAt: Date }} event
 * @param {Date} now
 * @returns {'DRAFT' | 'PUBLISHED' | 'CLOSED' | 'CANCELLED'}
 */
export function eventStatus({ status, startsAt }, now) {
  return status === 'PUBLISHED' && startsAt <= now ? 'CLOSED' : status;
}

/**
 * Admins manage every event, organizers their own.
 *
 * @param {{ id: string, role: string } | null | undefined} actor
 * @param {{ organizerId: string }} event
 */
export const canManageEvent = (actor, event) =>
  actor?.role === 'ADMIN' || (actor?.role === 'ORGANIZER' && actor.id === event.organizerId);

/**
 * @param {keyof typeof TRANSITIONS} action
 * @param {{ status: string, startsAt: Date }} event
 * @param {Date} now
 * @returns {string | undefined} The new status, if the action changes it.
 * @throws {AppError} `INVALID_TRANSITION`
 */
export function assertEventAction(action, event, now) {
  const { from, to, refusal } = TRANSITIONS[action];
  const status = eventStatus(event, now);
  if (!from.includes(status)) {
    throw new AppError('INVALID_TRANSITION', `This event is ${status.toLowerCase()} and ${refusal}`);
  }
  return to;
}
