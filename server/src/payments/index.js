import { createMockProvider } from './mock.js';
import { createStripeProvider } from './stripe.js';

/**
 * @typedef {object} PaymentProvider Contract of every adapter (architecture.md §7).
 *   A call that throws means "no answer": the outcome is unknown and the same
 *   call may be repeated with the same idempotency key.
 * @property {string} name Stored with each payment.
 * @property {{ publishableKey: string }} [cardForm] Present if the buyer types a card into a
 *   form of the provider. `createPayment` then needs the `cardToken` of that form.
 * @property {(payment: { amountCents: number, reservationId: string, idempotencyKey: string, cardToken?: string })
 *   => Promise<{ status: 'SUCCEEDED' | 'FAILED', providerRef: string | null,
 *     reason?: 'DECLINED' | 'NEEDS_BANK' | 'AMOUNT_TOO_SMALL' }>} createPayment
 *   Once it answered `FAILED`, this payment can never succeed any more.
 * @property {(payment: { amountCents: number, reservationId: string, idempotencyKey: string })
 *   => Promise<{ status: 'SUCCEEDED' | 'FAILED', providerRef: string } | null>} findPayment
 *   What became of an earlier `createPayment`, or `null` if it never arrived. If it is unpaid, it stays so.
 * @property {(refund: { providerRef: string, idempotencyKey: string })
 *   => Promise<{ status: 'REFUNDED' | 'FAILED' }>} refund
 */

/**
 * @param {{ paymentProvider: string, stripeSecretKey?: string, stripePublishableKey?: string }} config
 * @returns {PaymentProvider}
 */
export function createPaymentProvider({ paymentProvider, stripeSecretKey, stripePublishableKey }) {
  if (paymentProvider === 'stripe') {
    return createStripeProvider({ secretKey: stripeSecretKey, publishableKey: stripePublishableKey });
  }
  return createMockProvider();
}

/**
 * Adds a time limit and a few retries to every call. Retrying is safe because
 * the idempotency key stays the same.
 *
 * @param {PaymentProvider} provider
 * @param {{ timeoutMs?: number, attempts?: number }} [options]
 * @returns {PaymentProvider}
 */
export function withRetries(provider, { timeoutMs = 5000, attempts = 3 } = {}) {
  async function once(method, input) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The payment provider did not answer in time')), timeoutMs);
    });
    try {
      return await Promise.race([provider[method](input), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
  const call = (method) => async (input) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await once(method, input);
      } catch (error) {
        if (attempt >= attempts) throw error;
      }
    }
  };
  return {
    name: provider.name,
    cardForm: provider.cardForm,
    createPayment: call('createPayment'),
    findPayment: call('findPayment'),
    refund: call('refund'),
  };
}
