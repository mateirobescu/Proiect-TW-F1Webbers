import { AUDIT_ACTIONS } from '@f1/shared';
import { describe, expect, it } from 'vitest';
import { actionName, entryNote, entryTitle, groupEntries } from '../src/audit/entries.js';

const entry = (action, more = {}) => ({
  action,
  outcome: 'SUCCESS',
  occurredAt: '2027-01-15T12:00:00Z',
  reason: null,
  details: {},
  ...more,
});

describe('audit entries in words', () => {
  it('has a name for every action', () => {
    for (const action of AUDIT_ACTIONS) expect(actionName(action)).not.toBe(action);
  });

  it('tells success, refusal and failure apart', () => {
    expect(entryTitle(entry('HOLD_CREATED'))).toBe('Checkout started');
    expect(entryTitle(entry('RESERVATION_CANCELLED', { outcome: 'REJECTED' }))).toBe('Cancellation refused');
    expect(entryTitle(entry('PAYMENT_REFUNDED', { outcome: 'FAILED' }))).toBe('Refund failed');
  });

  it('puts tickets of the same moment on one line, and nothing else', () => {
    const issued = (seat) => entry('TICKET_ISSUED', { details: { seat } });
    const groups = groupEntries([
      entry('PAYMENT_FAILED'),
      entry('PAYMENT_FAILED'),
      issued('A-A-1'),
      issued('A-A-2'),
      entry('TICKET_ISSUED', { occurredAt: '2027-01-15T12:01:00Z' }),
    ]);
    expect(groups.map((group) => group.length)).toEqual([1, 1, 2, 1]);
    expect(entryTitle(groups[2][0], 2)).toBe('2 tickets issued');
    expect(entryNote(groups[2])).toBe('2 seats: A-A-1, A-A-2');
    expect(entryNote(groups[2], new Map([['A', 'Stalls']]))).toBe('2 seats: Stalls A1, Stalls A2');
  });

  it('explains reasons and keeps unknown ones readable', () => {
    expect(entryNote([entry('RESERVATION_CONFIRMED', { reason: 'HOLD_EXPIRED' })])).toBe('the time had run out');
    expect(entryNote([entry('RESERVATION_CONFIRMED', { reason: 'SOMETHING_NEW' })])).toBe('SOMETHING_NEW');
    expect(entryNote([entry('HOLD_EXPIRED')])).toBe('');
  });
});
