/** A payment without an answer for this long belongs to a request that is gone. */
const ABANDONED_AFTER_MS = 60_000;
const BATCH = 100;

/**
 * Gives money back for reservations that ended without tickets: cancelled ones,
 * and holds that ran out or were cancelled while the payment was under way.
 * Everything is found from stored state, so a refund that fails, or a crash
 * between payment and refund, is picked up by the next sweep.
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize, select: Function, clock: { now(): Date },
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   payments: import('../payments/index.js').PaymentProvider,
 * }} deps
 */
export function createPaymentSettler({ sequelize, select, audit, clock, payments }) {
  /** Moves a payment to a final status once, however many settlers try. */
  const finish = (ctx, payment, { status, from, providerRef = null, ...entry }) =>
    sequelize.transaction(async (transaction) => {
      const changed = await select(
        `UPDATE payments SET status = $status, provider_ref = coalesce($providerRef, provider_ref), updated_at = $now
          WHERE id = $id AND status = ANY($from::text[]) RETURNING id`,
        { id: payment.id, status, from, providerRef, now: clock.now() },
        transaction,
      );
      if (changed.length === 0) return;
      await audit.record(transaction, ctx, { ...subject(payment), action: `PAYMENT_${status}`, ...entry });
    });

  const subject = ({ id, reservationId, eventId, amountCents }) => ({
    targetType: 'payment',
    targetId: id,
    reservationId,
    eventId,
    details: { amountCents },
  });

  async function settleOne(ctx, payment) {
    let { providerRef } = payment;
    if (payment.status === 'PENDING') {
      const found = await payments.findPayment({
        amountCents: payment.amountCents,
        reservationId: payment.reservationId,
        idempotencyKey: payment.id,
      });
      if (found?.status !== 'SUCCEEDED') {
        await finish(ctx, payment, { status: 'FAILED', from: ['PENDING'], outcome: 'FAILED', reason: 'NEVER_ARRIVED' });
        return 'nothing to refund';
      }
      providerRef = found.providerRef;
    }
    const { status } = await payments.refund({ providerRef, idempotencyKey: `refund-${payment.id}` });
    if (status !== 'REFUNDED') throw new Error('The payment provider refused the refund');
    await finish(ctx, payment, { status: 'REFUNDED', from: ['PENDING', 'SUCCEEDED'], providerRef });
    return 'refunded';
  }

  /**
   * @param {import('./audit.js').Context} ctx
   * @param {{ reservationId?: string }} [scope] One reservation, or the oldest open cases.
   * @returns {Promise<{ refunded: number, failed: number }>} Failed ones are tried again by the next sweep.
   */
  return async function settlePayments(ctx, { reservationId } = {}) {
    const open = await select(
      `SELECT p.id, p.status, p.provider_ref AS "providerRef", p.amount_cents AS "amountCents",
              r.id AS "reservationId", r.event_id AS "eventId"
         FROM payments p JOIN reservations r ON r.id = p.reservation_id
        WHERE r.status IN ('EXPIRED', 'CANCELLED')
          AND (p.status = 'SUCCEEDED' OR (p.status = 'PENDING' AND p.updated_at <= $abandoned))
          ${reservationId ? 'AND r.id = $reservationId' : ''}
        ORDER BY p.updated_at LIMIT ${BATCH}`,
      { abandoned: new Date(clock.now() - ABANDONED_AFTER_MS), ...(reservationId && { reservationId }) },
    );
    const result = { refunded: 0, failed: 0 };
    for (const payment of open) {
      try {
        if ((await settleOne(ctx, payment)) === 'refunded') result.refunded += 1;
      } catch {
        result.failed += 1;
        await sequelize.transaction(async (transaction) => {
          // To the back of the queue, so one hopeless refund does not block the others.
          await select(
            'UPDATE payments SET updated_at = $now WHERE id = $id RETURNING id',
            { id: payment.id, now: clock.now() },
            transaction,
          );
          // Only the first failure is evidence; the sweeper would repeat it every few seconds.
          if (reservationId) {
            const failure = { action: 'PAYMENT_REFUNDED', outcome: 'FAILED', reason: 'PROVIDER_ERROR' };
            await audit.record(transaction, ctx, { ...subject(payment), ...failure });
          }
        });
      }
    }
    return result;
  };
}
