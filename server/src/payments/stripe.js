import { CURRENCY } from '@f1/shared';
import Stripe from 'stripe';

/** Errors that say "this will not work", unlike a lost connection, which says nothing. */
const isRefusal = (error) => error.type === 'StripeCardError' || error.type === 'StripeInvalidRequestError';

/**
 * Stripe in test mode: real requests, but no real money.
 *
 * The browser gives the card to Stripe and gets a token for it, so card numbers
 * never reach this server. A payment takes two calls. The first opens it under our
 * idempotency key, so repeating it always finds the same payment; the second
 * charges the card. Cards that need a confirmation by the bank (3D Secure) are
 * refused, because our checkout has no state for "waiting for the buyer".
 *
 * @param {{ secretKey: string, publishableKey: string, stripe?: Stripe }} options `stripe` is for tests.
 * @returns {import('./index.js').PaymentProvider}
 */
export function createStripeProvider({
  secretKey,
  publishableKey,
  // `withRetries` repeats, within the time that the browser waits.
  stripe = new Stripe(secretKey, { timeout: 5000, maxNetworkRetries: 0 }),
}) {
  const open = ({ amountCents, reservationId, idempotencyKey }) =>
    stripe.paymentIntents.create(
      {
        amount: amountCents,
        currency: CURRENCY.toLowerCase(),
        allowed_payment_method_types: ['card'],
        metadata: { paymentId: idempotencyKey, reservationId },
      },
      { idempotencyKey },
    );

  /** Makes sure that an unpaid payment stays unpaid, whoever still tries to pay it. */
  async function close(id) {
    try {
      await stripe.paymentIntents.cancel(id);
    } catch (error) {
      const status = error.payment_intent?.status;
      if (status === 'succeeded') return { status: 'SUCCEEDED', providerRef: id };
      if (status !== 'canceled') throw error;
    }
    return { status: 'FAILED', providerRef: id };
  }

  return {
    name: 'stripe',
    cardForm: { publishableKey },

    async createPayment({ cardToken, ...payment }) {
      let id;
      try {
        ({ id } = await open(payment));
      } catch (error) {
        if (error.code !== 'amount_too_small') throw error;
        return { status: 'FAILED', providerRef: null, reason: 'AMOUNT_TOO_SMALL' };
      }
      try {
        const { status } = await stripe.paymentIntents.confirm(
          id,
          { confirmation_token: cardToken, error_on_requires_action: true },
          { idempotencyKey: `${payment.idempotencyKey}-${cardToken}` },
        );
        if (status !== 'succeeded') throw new Error(`Stripe left the payment ${status}`);
        return { status: 'SUCCEEDED', providerRef: id };
      } catch (error) {
        if (!isRefusal(error)) throw error;
        // Also the way to learn that an earlier attempt, whose answer got lost, was paid.
        const reason = error.code === 'authentication_required' ? 'NEEDS_BANK' : 'DECLINED';
        return { ...(await close(id)), reason };
      }
    },

    async findPayment(payment) {
      const intent = await open(payment);
      const found = await close(intent.id);
      if (intent.lastResponse.headers['idempotent-replayed']) return found;
      // Stripe forgets keys after a day at the earliest. By then its search knows the payment.
      const query = `metadata['paymentId']:'${payment.idempotencyKey}'`;
      const { data } = await stripe.paymentIntents.search({ query });
      const earlier = data.find(({ id }) => id !== intent.id);
      return earlier ? close(earlier.id) : null;
    },

    async refund({ providerRef, idempotencyKey }) {
      // Paid before Stripe was switched on, with the simulated provider: there is no money to give back.
      if (!providerRef.startsWith('pi_')) return { status: 'REFUNDED' };
      try {
        const { status } = await stripe.refunds.create({ payment_intent: providerRef }, { idempotencyKey });
        return { status: status === 'succeeded' || status === 'pending' ? 'REFUNDED' : 'FAILED' };
      } catch (error) {
        if (error.code === 'charge_already_refunded') return { status: 'REFUNDED' };
        if (isRefusal(error)) return { status: 'FAILED' };
        throw error;
      }
    },
  };
}
