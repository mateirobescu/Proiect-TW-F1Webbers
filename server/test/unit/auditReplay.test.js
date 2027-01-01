import { describe, expect, it } from 'vitest';
import { replayEvent, replayReservation, replaySettings, replayUser } from '../../src/domain/auditReplay.js';

const entry = (action, targetType, details = {}, more = {}) => ({
  action,
  outcome: 'SUCCESS',
  targetType,
  targetId: `${targetType}-1`,
  actorId: 'buyer',
  details,
  ...more,
});
const held = entry('HOLD_CREATED', 'reservation', { after: 'HELD', seats: ['A-A-1'], totalCents: 5000 });
const requested = entry('PAYMENT_REQUESTED', 'payment', { amountCents: 5000 });
const paid = entry('PAYMENT_SUCCEEDED', 'payment', { amountCents: 5000 });
const confirmed = entry('RESERVATION_CONFIRMED', 'reservation', { before: 'HELD', after: 'CONFIRMED' });
const issued = entry('TICKET_ISSUED', 'ticket', { before: 'HELD', after: 'VALID' });
const used = entry('TICKET_CHECKED_IN', 'ticket', {}, { actorId: 'organizer' });
const bought = [held, requested, paid, confirmed, issued];

describe('replaying a reservation', () => {
  it('ends where the entries end, and ignores what was refused', () => {
    const refused = entry('RESERVATION_CANCELLED', 'reservation', {}, { outcome: 'REJECTED', actorId: 'stranger' });
    const unanswered = entry('PAYMENT_REFUNDED', 'payment', {}, { outcome: 'FAILED' });
    expect(replayReservation([...bought, refused, unanswered, used])).toEqual({
      status: 'CONFIRMED',
      userId: 'buyer',
      totalCents: 5000,
      seats: ['A-A-1'],
      cancelledBy: null,
      tickets: new Map([['ticket-1', { status: 'VALID', usedBy: 'organizer' }]]),
      payments: new Map([['payment-1', { status: 'SUCCEEDED', amountCents: 5000 }]]),
    });
  });

  it('a free reservation needs no payment', () => {
    const free = { ...held, details: { ...held.details, totalCents: 0 } };
    expect(replayReservation([free, confirmed]).status).toBe('CONFIRMED');
  });

  it.each([
    ['confirmed without a payment', [held, confirmed], 'RESERVATION_CONFIRMED without a payment'],
    ['confirmed after a declined payment', [held, requested, entry('PAYMENT_FAILED', 'payment', {}, { outcome: 'FAILED' }), confirmed], 'without a payment'],
    ['paid without a request', [held, paid], 'PAYMENT_SUCCEEDED cannot follow nothing'],
    ['paid back twice', [...bought, entry('PAYMENT_REFUNDED', 'payment'), entry('PAYMENT_REFUNDED', 'payment')], 'PAYMENT_REFUNDED cannot follow REFUNDED'],
    ['used before it was issued', [held, used], 'A ticket was used while undefined'],
    ['used twice', [...bought, used, used], 'A ticket was used twice'],
    ['confirmed without a hold', [confirmed], 'starts from HELD, but it was undefined'],
  ])('refuses a story that cannot be: %s', (_name, entries, message) => {
    expect(() => replayReservation(entries)).toThrow(message);
  });
});

describe('replaying an event', () => {
  const created = entry('EVENT_CREATED', 'event', { title: 'Old', venue: 'Hall', seats: 10 }, { actorId: 'organizer' });
  const changed = entry('EVENT_UPDATED', 'event', { before: { title: 'Old' }, after: { title: 'New' } });
  const published = entry('EVENT_PUBLISHED', 'event', { seats: 12 });

  it('follows its changes, and ignores what was refused', () => {
    const refused = entry('EVENT_CANCELLED', 'event', {}, { outcome: 'REJECTED' });
    expect(replayEvent([created, changed, published, refused])).toEqual({
      status: 'PUBLISHED',
      organizerId: 'organizer',
      seats: 12,
      fields: { title: 'New', venue: 'Hall' },
    });
  });

  it.each([
    ['published twice', [created, published, published], 'EVENT_PUBLISHED cannot follow PUBLISHED'],
    ['changed after it was deleted', [created, entry('EVENT_DELETED', 'event'), changed], 'EVENT_UPDATED cannot follow DELETED'],
    ['an action of something else', [entry('TICKET_ISSUED', 'event')], 'TICKET_ISSUED is unknown here'],
  ])('refuses a story that cannot be: %s', (_name, entries, message) => {
    expect(() => replayEvent(entries)).toThrow(message);
  });
});

describe('replaying the settings', () => {
  it('sign-up is open until the log says otherwise', () => {
    expect(replaySettings([])).toEqual({ registrationOpen: true });
    const details = { before: { registrationOpen: true }, after: { registrationOpen: false } };
    expect(replaySettings([entry('REGISTRATION_CLOSED', 'setting', details)])).toEqual({ registrationOpen: false });
  });
});

describe('replaying an account', () => {
  const registered = entry('USER_REGISTERED', 'user', { role: 'ATTENDEE' });
  const change = (action, before, after) => entry(action, 'user', { before, after });

  it('follows its role and whether it is active', () => {
    const entries = [
      registered,
      change('USER_ROLE_CHANGED', { role: 'ATTENDEE' }, { role: 'ORGANIZER' }),
      { ...change('USER_ROLE_CHANGED', { role: 'ORGANIZER' }, { role: 'ADMIN' }), outcome: 'REJECTED' },
      change('USER_DEACTIVATED', { isActive: true }, { isActive: false }),
    ];
    expect(replayUser(entries)).toEqual({ role: 'ORGANIZER', isActive: false });
  });

  it('refuses a change from something it was not', () => {
    const entries = [registered, change('USER_ROLE_CHANGED', { role: 'ADMIN' }, { role: 'ORGANIZER' })];
    expect(() => replayUser(entries)).toThrow('starts from ADMIN, but it was ATTENDEE');
  });
});
