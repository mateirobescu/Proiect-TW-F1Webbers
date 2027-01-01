import { describe, expect, it, vi } from 'vitest';
import { assertReservationAction, relationsTo, reservationStatus } from '../../src/domain/reservations.js';
import { startSweeper } from '../../src/jobs/sweeper.js';
import { createPaymentProvider, withRetries } from '../../src/payments/index.js';
import { createMockProvider } from '../../src/payments/mock.js';
import { retryDeadlocks } from '../../src/services/retryDeadlocks.js';

const NOW = new Date('2027-01-15T12:00:00Z');
const inHours = (hours) => new Date(NOW.getTime() + hours * 3_600_000);

describe('reservation state machine', () => {
  const reservation = (status) => ({ status, expiresAt: inHours(status === 'RUN_OUT' ? 0 : 1) });
  const act = (action, status, relations, startsIn = 48) =>
    assertReservationAction(
      action,
      status === 'RUN_OUT' ? { ...reservation(status), status: 'HELD' } : reservation(status),
      { relations, event: { startsAt: inHours(startsIn) }, now: NOW, cutoffHours: 24 },
    );

  // Every action × status × relation. A string starting with ! is a refusal.
  it.each([
    ['confirm', 'owner', { HELD: 'CONFIRMED', RUN_OUT: '!HOLD_EXPIRED', CONFIRMED: null, EXPIRED: '!HOLD_EXPIRED', CANCELLED: '!INVALID_TRANSITION' }],
    ['confirm', 'staff', { HELD: '!FORBIDDEN', RUN_OUT: '!FORBIDDEN', CONFIRMED: '!FORBIDDEN', EXPIRED: '!FORBIDDEN', CANCELLED: '!FORBIDDEN' }],
    ['confirm', 'nobody', { HELD: '!FORBIDDEN', RUN_OUT: '!FORBIDDEN', CONFIRMED: '!FORBIDDEN', EXPIRED: '!FORBIDDEN', CANCELLED: '!FORBIDDEN' }],
    ['cancel', 'owner', { HELD: 'CANCELLED', RUN_OUT: '!HOLD_EXPIRED', CONFIRMED: 'CANCELLED', EXPIRED: '!HOLD_EXPIRED', CANCELLED: null }],
    ['cancel', 'staff', { HELD: 'CANCELLED', RUN_OUT: '!HOLD_EXPIRED', CONFIRMED: 'CANCELLED', EXPIRED: '!HOLD_EXPIRED', CANCELLED: null }],
    ['cancel', 'nobody', { HELD: '!FORBIDDEN', RUN_OUT: '!FORBIDDEN', CONFIRMED: '!FORBIDDEN', EXPIRED: '!FORBIDDEN', CANCELLED: '!FORBIDDEN' }],
  ])('%s by %s', (action, relation, expected) => {
    for (const [status, outcome] of Object.entries(expected)) {
      let actual;
      try {
        actual = act(action, status, relation === 'nobody' ? [] : [relation]);
      } catch (error) {
        actual = `!${error.code}`;
      }
      expect(actual, status).toBe(outcome);
    }
  });

  it('the owner may cancel tickets until exactly the cutoff, staff until the event starts', () => {
    expect(act('cancel', 'CONFIRMED', ['owner'], 24.001)).toBe('CANCELLED');
    expect(() => act('cancel', 'CONFIRMED', ['owner'], 24)).toThrow(/up to 24 hours/);
    expect(act('cancel', 'CONFIRMED', ['staff'], 1)).toBe('CANCELLED');
    expect(act('cancel', 'CONFIRMED', ['owner', 'staff'], 1)).toBe('CANCELLED');
    expect(() => act('cancel', 'CONFIRMED', ['staff'], 0)).toThrow(/has started/);
  });

  it('once the event has started a hold can be given back but not confirmed', () => {
    expect(act('cancel', 'HELD', ['owner'], 0)).toBe('CANCELLED');
    expect(() => act('confirm', 'HELD', ['owner'], 0)).toThrow(/has started/);
  });

  it('a hold is over at the very instant it expires', () => {
    expect(reservationStatus({ status: 'HELD', expiresAt: NOW }, NOW)).toBe('EXPIRED');
    expect(reservationStatus({ status: 'HELD', expiresAt: new Date(NOW.getTime() + 1) }, NOW)).toBe('HELD');
    expect(reservationStatus({ status: 'CONFIRMED', expiresAt: NOW }, NOW)).toBe('CONFIRMED');
  });

  it('knows owners, the organizer of the event and admins', () => {
    const to = (actor) => relationsTo(actor, { userId: 'u' }, { organizerId: 'o' });
    expect(to({ id: 'u', role: 'ATTENDEE' })).toEqual(['owner']);
    expect(to({ id: 'x', role: 'ATTENDEE' })).toEqual([]);
    expect(to({ id: 'o', role: 'ORGANIZER' })).toEqual(['staff']);
    expect(to({ id: 'x', role: 'ORGANIZER' })).toEqual([]);
    expect(to({ id: 'o', role: 'ATTENDEE' })).toEqual([]); // no longer an organizer
    expect(to({ id: 'u', role: 'ADMIN' })).toEqual(['owner', 'staff']);
  });
});

describe('payment provider', () => {
  const input = { amountCents: 100, reservationId: 'r', idempotencyKey: 'k' };

  it('a lost answer is asked for again with the same key, and charged once', async () => {
    const mock = createMockProvider();
    mock.next('NO_ANSWER', 'UNREACHABLE');
    const result = await withRetries(mock, { timeoutMs: 10 }).createPayment(input);
    expect(result.status).toBe('SUCCEEDED');
    expect(mock.charges.size).toBe(1);
  });

  it('gives up after three attempts; a decline is an answer and is not retried', async () => {
    const mock = createMockProvider();
    mock.next('UNREACHABLE', 'UNREACHABLE', 'UNREACHABLE', 'DECLINE');
    const provider = withRetries(mock, { timeoutMs: 10 });
    await expect(provider.createPayment(input)).rejects.toThrow('unreachable');
    expect((await provider.createPayment(input)).status).toBe('FAILED');
  });

  it('is the configured one', () => {
    expect(createPaymentProvider({ paymentProvider: 'mock' }).name).toBe('mock');
    const keys = { stripeSecretKey: 'sk_test_x', stripePublishableKey: 'pk_test_x' };
    const stripe = withRetries(createPaymentProvider({ paymentProvider: 'stripe', ...keys }));
    expect(stripe).toMatchObject({ name: 'stripe', cardForm: { publishableKey: 'pk_test_x' } });
  });
});

describe('retryDeadlocks', () => {
  const deadlock = Object.assign(new Error('deadlock detected'), { original: { code: '40P01' } });

  it('runs a deadlocked transaction again, but not forever and not for other errors', async () => {
    const once = vi.fn().mockRejectedValueOnce(deadlock).mockResolvedValue('done');
    expect(await retryDeadlocks(once)).toBe('done');
    const always = vi.fn().mockRejectedValue(deadlock);
    await expect(retryDeadlocks(always)).rejects.toBe(deadlock);
    expect(always).toHaveBeenCalledTimes(3);
    const other = vi.fn().mockRejectedValue(new Error('other'));
    await expect(retryDeadlocks(other)).rejects.toThrow('other');
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe('sweeper', () => {
  it('keeps going after an error, never overlaps, and stops', async () => {
    vi.useFakeTimers();
    try {
      const logger = { error: vi.fn() };
      let release;
      const sweep = vi
        .fn()
        .mockRejectedValueOnce(new Error('database is away'))
        .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
        .mockResolvedValue();
      const stop = startSweeper({ sweep, intervalSeconds: 10, logger });

      await vi.advanceTimersByTimeAsync(10_000);
      expect(logger.error).toHaveBeenCalledWith({ job: 'sweeper', error: 'database is away' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sweep).toHaveBeenCalledTimes(2); // the second one is still running
      release();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sweep).toHaveBeenCalledTimes(3);
      await stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sweep).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
