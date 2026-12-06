import { randomUUID } from 'node:crypto';

/**
 * Payment provider that lives in this process: no accounts, keys or money. It
 * accepts every payment, unless a test tells it to behave differently.
 *
 * Like a real provider, it answers a repeated idempotency key with the first
 * result, so a payment is never taken twice.
 *
 * @returns {import('./index.js').PaymentProvider & { next: Function, charges: Map, refunds: Map }}
 */
export function createMockProvider() {
  const charges = new Map();
  const refunds = new Map();
  const queue = [];

  return {
    name: 'mock',
    charges,
    refunds,

    /**
     * Sets how the next calls behave, one each: `DECLINE`, `UNREACHABLE` (fails
     * before anything happens), `NO_ANSWER` (does the work, then never answers),
     * or a function to run before answering normally.
     */
    next(...behaviours) {
      queue.push(...behaviours);
    },

    async createPayment({ amountCents, idempotencyKey }) {
      const behaviour = queue.shift();
      if (behaviour === 'UNREACHABLE') throw new Error('Mock provider is unreachable');
      if (typeof behaviour === 'function') await behaviour();
      if (!charges.has(idempotencyKey)) {
        const status = behaviour === 'DECLINE' ? 'FAILED' : 'SUCCEEDED';
        charges.set(idempotencyKey, { status, providerRef: `mock_${randomUUID()}`, amountCents });
      }
      if (behaviour === 'NO_ANSWER') await new Promise(() => {});
      const { status, providerRef } = charges.get(idempotencyKey);
      return { status, providerRef };
    },

    async findPayment({ idempotencyKey }) {
      return charges.get(idempotencyKey) ?? null;
    },

    async refund({ providerRef, idempotencyKey }) {
      const behaviour = queue.shift();
      if (behaviour === 'UNREACHABLE') throw new Error('Mock provider is unreachable');
      if (behaviour === 'DECLINE') return { status: 'FAILED' };
      refunds.set(idempotencyKey, providerRef);
      return { status: 'REFUNDED' };
    },
  };
}
