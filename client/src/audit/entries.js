import { count, formatPrice } from '@/lib/format.js';

/** What each action is called once it happened, and the name of the attempt. */
const ACTIONS = {
  USER_REGISTERED: ['Account created', 'Sign-up'],
  USER_ROLE_CHANGED: ['Role changed', 'Role change'],
  USER_DEACTIVATED: ['Account deactivated', 'Deactivation'],
  USER_REACTIVATED: ['Account reactivated', 'Reactivation'],
  REGISTRATION_CLOSED: ['Sign-up closed', 'Closing sign-up'],
  REGISTRATION_OPENED: ['Sign-up opened', 'Opening sign-up'],
  EVENT_CREATED: ['Event created', 'New event'],
  EVENT_UPDATED: ['Event changed', 'Event change'],
  EVENT_PUBLISHED: ['Event published', 'Publishing'],
  EVENT_CANCELLED: ['Event cancelled', 'Event cancellation'],
  EVENT_DELETED: ['Draft deleted', 'Deleting the draft'],
  HOLD_CREATED: ['Checkout started', 'Checkout'],
  HOLD_EXPIRED: ['Time ran out', 'Expiry'],
  PAYMENT_REQUESTED: ['Payment requested', 'Payment'],
  PAYMENT_SUCCEEDED: ['Payment received', 'Payment'],
  PAYMENT_FAILED: ['Payment failed', 'Payment'],
  PAYMENT_REFUNDED: ['Money paid back', 'Refund'],
  RESERVATION_CONFIRMED: ['Reservation confirmed', 'Confirmation'],
  RESERVATION_CANCELLED: ['Reservation cancelled', 'Cancellation'],
  TICKET_ISSUED: ['Ticket issued', 'Ticket'],
  TICKET_CANCELLED: ['Ticket cancelled', 'Ticket cancellation'],
  TICKET_CHECKED_IN: ['Ticket used at the entrance', 'Entry'],
};
const PLURALS = { TICKET_ISSUED: 'tickets issued', TICKET_CANCELLED: 'tickets cancelled' };

const REASONS = {
  HOLD_EXPIRED: 'the time had run out',
  HOLD_LIMIT_REACHED: 'too many open checkouts',
  SEAT_UNAVAILABLE: 'a seat was already taken',
  INSUFFICIENT_CAPACITY: 'not enough free places',
  INVALID_TRANSITION: 'not possible in this state',
  CANCELLATION_CLOSED: 'too close to the event',
  TICKET_USED: 'the ticket was already used',
  TICKET_CANCELLED: 'the ticket was cancelled',
  TICKET_UNKNOWN: 'not a ticket for this event',
  NOT_FOUND: 'not theirs, or it does not exist',
  FORBIDDEN: 'not allowed',
  SEAT_IN_USE: 'a seat was in use',
  VALIDATION_ERROR: 'invalid values',
  DECLINED: 'the bank declined it',
  NEEDS_BANK: 'the card needs a confirmation by the bank',
  AMOUNT_TOO_SMALL: 'the amount is too small for a card',
  NO_ANSWER: 'no answer from the payment service',
  PROVIDER_ERROR: 'the payment service refused; it will be tried again',
};

/** The name of an action, for headings and filters. */
export const actionName = (action) => ACTIONS[action]?.[0] ?? action;

/** One line for an entry, or for several alike: "Checkout started", "3 tickets issued", "Cancellation refused". */
export function entryTitle({ action, outcome }, howMany = 1) {
  if (outcome === 'REJECTED') return `${ACTIONS[action]?.[1] ?? action} refused`;
  if (outcome === 'FAILED') return `${ACTIONS[action]?.[1] ?? action} failed`;
  return howMany > 1 && PLURALS[action] ? `${howMany} ${PLURALS[action]}` : actionName(action);
}

/** `L-A-12` → "Lower tier A12"; a standing place `P-3` → "Pit 3". Unknown sections keep their key. */
function seatText(key, sectionNames) {
  const [section, ...place] = key.split('-');
  return sectionNames?.has(section) ? `${sectionNames.get(section)} ${place.join('')}` : key;
}

/**
 * What else the log knows about these entries, in a few words.
 * @param {object[]} entries
 * @param {Map<string, string>} [sectionNames] Section id → name, if known.
 */
export function entryNote(entries, sectionNames) {
  const [{ reason, details }] = entries;
  const seats = details.seats ?? entries.map((entry) => entry.details.seat).filter(Boolean);
  return [
    reason && (REASONS[reason] ?? reason),
    details.because === 'EVENT_CANCELLED' && 'the event was cancelled',
    Array.isArray(seats) && seats.length > 0 && `${count(seats.length, 'seat')}: ${seats.map((key) => seatText(key, sectionNames)).join(', ')}`,
    formatAmount(details.amountCents ?? details.totalCents),
  ]
    .filter(Boolean)
    .join(' · ');
}
const formatAmount = (cents) => (cents === undefined ? '' : formatPrice(cents));

/**
 * Puts neighbours together that say the same: twenty issued tickets are one line.
 * @returns {object[][]} Never empty groups, in the order of the entries.
 */
export function groupEntries(entries) {
  const groups = [];
  for (const entry of entries) {
    const last = groups.at(-1)?.[0];
    const alike =
      last &&
      PLURALS[entry.action] &&
      last.action === entry.action &&
      last.outcome === entry.outcome &&
      last.occurredAt === entry.occurredAt;
    if (alike) groups.at(-1).push(entry);
    else groups.push([entry]);
  }
  return groups;
}
