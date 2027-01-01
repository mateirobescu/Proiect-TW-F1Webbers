import { randomUUID } from 'node:crypto';

const refuse = (type, code, intent) => {
  throw Object.assign(new Error(code), { type, code, payment_intent: intent && { ...intent } });
};
const invalid = (code, intent) => refuse('StripeInvalidRequestError', code, intent);

/** What the cards of https://docs.stripe.com/testing do. */
const CARDS = {
  pm_card_visa: null,
  pm_card_visa_chargeDeclined: 'card_declined',
  pm_card_authenticationRequired: 'authentication_required',
};

/**
 * The few calls of Stripe that we use, with the answers that the real one gave.
 * `npm run test:stripe` runs the same tests against the real one.
 */
export function createFakeStripe() {
  const intents = new Map();
  const tokens = new Map();
  const answers = new Map();

  /** A repeated key gets the first answer again, also if that was an error. */
  async function once(key, work) {
    const earlier = answers.get(key);
    const answer = earlier ?? Promise.try(work);
    if (key) answers.set(key, answer);
    return { ...(await answer), lastResponse: { headers: earlier ? { 'idempotent-replayed': 'true' } : {} } };
  }

  return {
    intents,
    /** Stripe does this after a day at the earliest. */
    forgetKeys: () => answers.clear(),
    testHelpers: {
      confirmationTokens: {
        async create({ payment_method: card }) {
          const id = `ctoken_${randomUUID().replaceAll('-', '')}`;
          tokens.set(id, card);
          return { id };
        },
      },
    },
    paymentIntents: {
      create: ({ amount, metadata }, { idempotencyKey } = {}) =>
        once(idempotencyKey, () => {
          if (amount < 200) invalid('amount_too_small');
          const intent = { id: `pi_${randomUUID()}`, amount, metadata, status: 'requires_payment_method' };
          intents.set(intent.id, intent);
          return { ...intent };
        }),
      confirm: (id, { confirmation_token: token }, { idempotencyKey } = {}) =>
        once(idempotencyKey, () => {
          const intent = intents.get(id);
          if (!tokens.has(token)) invalid('resource_missing', intent);
          if (intent.status !== 'requires_payment_method') invalid('payment_intent_unexpected_state', intent);
          const problem = CARDS[tokens.get(token)];
          if (problem) refuse('StripeCardError', problem, intent);
          intent.status = 'succeeded';
          return { ...intent };
        }),
      async cancel(id) {
        const intent = intents.get(id);
        if (intent.status !== 'requires_payment_method') invalid('payment_intent_unexpected_state', intent);
        intent.status = 'canceled';
        return { ...intent };
      },
      async retrieve(id) {
        return { ...intents.get(id) };
      },
      async search({ query }) {
        const paymentId = query.match(/'([^']+)'$/)[1];
        return { data: [...intents.values()].filter(({ metadata }) => metadata.paymentId === paymentId) };
      },
    },
    refunds: {
      create: ({ payment_intent: id }, { idempotencyKey } = {}) =>
        once(idempotencyKey, () => {
          const intent = intents.get(id);
          if (!intent) invalid('resource_missing');
          if (intent.refunded) invalid('charge_already_refunded');
          if (intent.status !== 'succeeded') invalid('payment_intent_unexpected_state');
          intent.refunded = true;
          return { status: 'succeeded' };
        }),
    },
  };
}
