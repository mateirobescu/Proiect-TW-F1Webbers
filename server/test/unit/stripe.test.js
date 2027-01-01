import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { describe, expect, it, vi } from 'vitest';
import { createStripeProvider } from '../../src/payments/stripe.js';
import { createFakeStripe } from '../helpers/fakeStripe.js';

// Without a key this runs on a stand-in. `npm run test:stripe` runs it on the real Stripe, in test mode.
const secretKey = process.env.STRIPE_SECRET_KEY;
if (process.env.TEST_STRIPE && !secretKey?.startsWith('sk_test_')) throw new Error('STRIPE_SECRET_KEY must be a test key');

const stripe = secretKey ? new Stripe(secretKey) : createFakeStripe();
const provider = createStripeProvider({ publishableKey: 'pk_test_x', stripe });

const card = async (name) =>
  (await stripe.testHelpers.confirmationTokens.create({ payment_method: `pm_card_${name}` })).id;
const newPayment = (more) => ({ amountCents: 9000, reservationId: randomUUID(), idempotencyKey: randomUUID(), ...more });
const pay = async (payment, name = 'visa') => provider.createPayment({ ...payment, cardToken: await card(name) });
const statusOf = async ({ providerRef }) => (await stripe.paymentIntents.retrieve(providerRef)).status;

describe(`Stripe (${secretKey ? 'the real one' : 'a stand-in'})`, { timeout: 30_000, concurrent: true }, () => {
  it('takes the money, and takes it once however often it is asked', async () => {
    const payment = newPayment();
    const cardToken = await card('visa');
    const first = await provider.createPayment({ ...payment, cardToken });
    expect(first).toEqual({ status: 'SUCCEEDED', providerRef: expect.stringMatching(/^pi_/) });
    expect(await provider.createPayment({ ...payment, cardToken })).toEqual(first);
    // The answer got lost, and the buyer pressed Pay again: a new token for the same payment.
    expect(await pay(payment)).toMatchObject(first);
    expect(await provider.findPayment(payment)).toEqual(first);
  });

  it.each([
    ['visa_chargeDeclined', 'DECLINED'],
    ['authenticationRequired', 'NEEDS_BANK'],
  ])('%s: refused, and this payment can never be paid any more', async (name, reason) => {
    const payment = newPayment();
    const refused = await pay(payment, name);
    expect(refused).toMatchObject({ status: 'FAILED', reason });
    expect(await statusOf(refused)).toBe('canceled');
    expect(await pay(payment)).toMatchObject({ status: 'FAILED', providerRef: refused.providerRef });
    expect(await pay(newPayment({ reservationId: payment.reservationId }))).toMatchObject({ status: 'SUCCEEDED' });
  });

  it('two cards for one payment at the same moment: one is charged, and both learn that it is paid', async () => {
    const payment = newPayment();
    const answers = await Promise.allSettled([pay(payment), pay(payment)]);
    const refs = new Set(answers.filter(({ value }) => value?.status === 'SUCCEEDED').map(({ value }) => value.providerRef));
    expect(refs.size).toBe(1);
    expect(answers.every(({ value }) => value?.status !== 'FAILED')).toBe(true);
  });

  it('a token that means nothing and an amount below the minimum are refused', async () => {
    const payment = newPayment();
    expect(await provider.createPayment({ ...payment, cardToken: 'ctoken_nope' })).toMatchObject({ status: 'FAILED' });
    const tiny = { status: 'FAILED', providerRef: null, reason: 'AMOUNT_TOO_SMALL' };
    expect(await pay(newPayment({ amountCents: 100 }))).toEqual(tiny);
  });

  it('a payment that never arrived is reported as such, and cannot arrive later', async () => {
    const payment = newPayment();
    expect(await provider.findPayment(payment)).toBeNull();
    expect(await pay(payment)).toMatchObject({ status: 'FAILED' });
  });

  it('gives the money back once', async () => {
    const payment = newPayment();
    const { providerRef } = await pay(payment);
    const refund = { providerRef, idempotencyKey: `refund-${payment.idempotencyKey}` };
    expect(await provider.refund(refund)).toEqual({ status: 'REFUNDED' });
    expect(await provider.refund(refund)).toEqual({ status: 'REFUNDED' });
    expect(await provider.refund({ ...refund, idempotencyKey: randomUUID() })).toEqual({ status: 'REFUNDED' });
  });

  it('says so if there is nothing to give back, but accepts payments of the simulated provider', async () => {
    const { providerRef } = await pay(newPayment(), 'visa_chargeDeclined');
    expect(await provider.refund({ providerRef, idempotencyKey: randomUUID() })).toEqual({ status: 'FAILED' });
    expect(await provider.refund({ providerRef: 'mock_1', idempotencyKey: randomUUID() })).toEqual({ status: 'REFUNDED' });
  });
});

describe('Stripe: what the real one does not do on demand', () => {
  const setUp = () => {
    const fake = createFakeStripe();
    return { fake, provider: createStripeProvider({ publishableKey: 'pk_test_x', stripe: fake }) };
  };
  const tokenOf = async (fake) => (await fake.testHelpers.confirmationTokens.create({ payment_method: 'pm_card_visa' })).id;
  const lost = Object.assign(new Error('connection lost'), { type: 'StripeConnectionError' });

  it('a lost connection is no answer, in every call', async () => {
    const { fake, provider } = setUp();
    const payment = { ...newPayment(), cardToken: await tokenOf(fake) };
    for (const method of ['create', 'confirm']) {
      vi.spyOn(fake.paymentIntents, method).mockRejectedValueOnce(lost);
      await expect(provider.createPayment(payment)).rejects.toBe(lost);
    }
    vi.spyOn(fake.paymentIntents, 'cancel').mockRejectedValueOnce(lost);
    await expect(provider.findPayment(payment)).rejects.toBe(lost);
    vi.spyOn(fake.refunds, 'create').mockRejectedValueOnce(lost);
    await expect(provider.refund({ providerRef: 'pi_1', idempotencyKey: 'k' })).rejects.toBe(lost);
  });

  it('a payment that Stripe still works on is neither paid nor refused', async () => {
    const { fake, provider } = setUp();
    vi.spyOn(fake.paymentIntents, 'confirm').mockResolvedValueOnce({ status: 'processing' });
    await expect(provider.createPayment({ ...newPayment(), cardToken: 'ctoken_x' })).rejects.toThrow('processing');
  });

  it('finds a paid one after Stripe has forgotten the key', async () => {
    const { fake, provider } = setUp();
    const payment = newPayment();
    const paid = await provider.createPayment({ ...payment, cardToken: await tokenOf(fake) });
    fake.forgetKeys();
    expect(await provider.findPayment(payment)).toEqual(paid);
  });

  it('a refund that fails later is not reported as done', async () => {
    const { fake, provider } = setUp();
    vi.spyOn(fake.refunds, 'create').mockResolvedValueOnce({ status: 'failed' });
    expect(await provider.refund({ providerRef: 'pi_1', idempotencyKey: 'k' })).toEqual({ status: 'FAILED' });
  });
});
