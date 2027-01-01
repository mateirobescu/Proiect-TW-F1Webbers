/** Where each action may start from (`undefined` is nothing yet), and the status it leaves behind. */
const PAYMENT_STEPS = {
  PAYMENT_REQUESTED: { from: [undefined], to: 'PENDING' },
  PAYMENT_SUCCEEDED: { from: ['PENDING', 'FAILED'], to: 'SUCCEEDED' },
  PAYMENT_FAILED: { from: ['PENDING'], to: 'FAILED' },
  // From PENDING if the answer was lost and the sweeper found out later that it was paid.
  PAYMENT_REFUNDED: { from: ['PENDING', 'SUCCEEDED'], to: 'REFUNDED' },
};
const EVENT_STEPS = {
  EVENT_CREATED: { from: [undefined], to: 'DRAFT' },
  EVENT_UPDATED: { from: ['DRAFT', 'PUBLISHED'] },
  EVENT_PUBLISHED: { from: ['DRAFT'], to: 'PUBLISHED' },
  EVENT_CANCELLED: { from: ['PUBLISHED'], to: 'CANCELLED' },
  EVENT_DELETED: { from: ['DRAFT'], to: 'DELETED' },
};

/** The status after `action`. Throws if it cannot follow `current`. */
function follow(steps, action, current) {
  const step = steps[action];
  if (!step) throw new Error(`${action} is unknown here`);
  if (!step.from.includes(current)) throw new Error(`${action} cannot follow ${current ?? 'nothing'}`);
  return step.to ?? current;
}

/**
 * @typedef {object} ReplayEntry One row of `audit_log`.
 * @property {string} action
 * @property {string} outcome
 * @property {string} targetType
 * @property {string} targetId
 * @property {string | null} actorId
 * @property {object} details
 */

/**
 * Rebuilds the life of a reservation from its audit entries and nothing else
 * (FR-U5): replays them in order and returns where that ends. Throws if an entry
 * does not continue from the state the entries before it left.
 *
 * @param {ReplayEntry[]} entries All entries of one reservation, by `id`.
 * @returns {{
 *   status: string | undefined, userId: string | undefined, totalCents: number | undefined, seats: string[],
 *   cancelledBy: string | null, tickets: Map<string, { status: string, usedBy: string | null }>,
 *   payments: Map<string, { status: string, amountCents: number }>,
 * }} A ticket is named in the log once it is issued.
 */
export function replayReservation(entries) {
  const state = { seats: [], cancelledBy: null, tickets: new Map(), payments: new Map() };
  for (const { action, outcome, targetType, targetId, actorId, details } of entries) {
    if (targetType === 'payment') {
      // A declined payment is a fact too, but a request without an answer changed nothing.
      if (outcome !== 'SUCCESS' && action !== 'PAYMENT_FAILED') continue;
      const earlier = state.payments.get(targetId);
      const status = follow(PAYMENT_STEPS, action, earlier?.status);
      state.payments.set(targetId, { status, amountCents: earlier?.amountCents ?? details.amountCents });
      continue;
    }
    if (outcome !== 'SUCCESS') continue;
    if (action === 'TICKET_CHECKED_IN') {
      const ticket = state.tickets.get(targetId);
      if (ticket?.status !== 'VALID') throw new Error(`A ticket was used while ${ticket?.status}`);
      if (ticket.usedBy) throw new Error('A ticket was used twice');
      ticket.usedBy = actorId; // still VALID: only its owner may no longer cancel it
      continue;
    }
    const current = targetType === 'ticket' ? (state.tickets.get(targetId)?.status ?? 'HELD') : state.status;
    if (details.before !== current) throw new Error(`${action} starts from ${details.before}, but it was ${current}`);
    if (targetType === 'ticket') {
      state.tickets.set(targetId, { usedBy: null, ...state.tickets.get(targetId), status: details.after });
      continue;
    }
    state.status = details.after;
    if (action === 'HOLD_CREATED') {
      Object.assign(state, { userId: actorId, totalCents: details.totalCents, seats: details.seats });
    }
    const paid = [...state.payments.values()].some((payment) => payment.status === 'SUCCEEDED');
    if (action === 'RESERVATION_CONFIRMED' && state.totalCents > 0 && !paid) throw new Error(`${action} without a payment`);
    if (action === 'RESERVATION_CANCELLED') state.cancelledBy = actorId;
  }
  return state;
}

/**
 * The same for an event. `fields` has what the log says about its title, venue,
 * description and start; `seats` is their number once it is published. The status
 * of a deleted draft is `DELETED`.
 *
 * @param {ReplayEntry[]} entries
 * @returns {{ status: string | undefined, organizerId: string | undefined, seats: number, fields: object }}
 */
export function replayEvent(entries) {
  const state = { status: undefined, seats: 0, fields: {} };
  for (const { action, outcome, actorId, details } of entries) {
    if (outcome !== 'SUCCESS') continue;
    state.status = follow(EVENT_STEPS, action, state.status);
    const { seats, layoutVersion, ...fields } = action === 'EVENT_UPDATED' ? details.after : details;
    if (action === 'EVENT_CREATED') state.organizerId = actorId;
    if (action === 'EVENT_CREATED' || action === 'EVENT_UPDATED') Object.assign(state.fields, fields);
    state.seats = seats ?? state.seats;
  }
  return state;
}

/** Applies every `{ before, after }` of successful entries to `state`, field by field. */
function applyChanges(state, entries) {
  for (const { action, outcome, details } of entries) {
    if (outcome !== 'SUCCESS') continue;
    for (const [field, before] of Object.entries(details.before ?? {})) {
      if (before !== state[field]) throw new Error(`${action} starts from ${before}, but it was ${state[field]}`);
      state[field] = details.after[field];
    }
  }
  return state;
}

/**
 * The same for an account.
 *
 * @param {ReplayEntry[]} entries
 * @returns {{ role: string | undefined, isActive: boolean }}
 */
export function replayUser(entries) {
  const registered = entries.find(({ action, outcome }) => action === 'USER_REGISTERED' && outcome === 'SUCCESS');
  return applyChanges({ role: registered?.details.role, isActive: true }, entries);
}

/**
 * The same for the settings of the site, which start with sign-up open.
 *
 * @param {ReplayEntry[]} entries
 * @returns {{ registrationOpen: boolean }}
 */
export const replaySettings = (entries) => applyChanges({ registrationOpen: true }, entries);
