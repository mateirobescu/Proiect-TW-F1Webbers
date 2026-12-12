import { AppError } from '../domain/errors.js';

/**
 * @typedef {object} Context Who is acting, and in which request.
 * @property {{ id: string, role: string } | null} actor `null` means the system itself (D6).
 * @property {string} [requestId]
 */

/**
 * @typedef {object} AuditSubject What an entry is about.
 * @property {string} action Stable upper-case name, e.g. `USER_ROLE_CHANGED`.
 * @property {string} targetType
 * @property {string} targetId
 * @property {string} [eventId]
 * @property {string} [reservationId]
 * @property {object} [details] Small JSON; never passwords, tokens or card data.
 */

/**
 * Writes the audit trail (ADR 0002, FR-U1 to FR-U3).
 *
 * @param {{ sequelize: import('sequelize').Sequelize, models: ReturnType<import('../db/models/index.js').initModels>, clock: { now(): Date } }} deps
 */
export function createAuditService({ sequelize, models, clock }) {
  const toRow = (ctx, entry) => ({
    ...entry,
    occurredAt: clock.now(),
    actorType: ctx.actor ? 'USER' : 'SYSTEM',
    actorId: ctx.actor?.id ?? null,
    requestId: ctx.requestId,
  });

  const insert = (ctx, entry, transaction) => models.AuditEntry.create(toRow(ctx, entry), { transaction });

  /** Records a refused attempt on its own, outside any transaction (FR-U3). */
  const recordRefusal = (ctx, attempt, error) =>
    insert(ctx, { ...attempt, outcome: 'REJECTED', reason: error.code });

  return {
    recordRefusal,

    /**
     * Records a change inside the caller's transaction, so the change and its
     * entry commit or roll back together (INV-5). Call it after the changed row
     * is locked: ids then follow the order of the changes. The outcome is
     * SUCCESS, unless the subject brings another one, such as a declined payment.
     *
     * @param {import('sequelize').Transaction} transaction
     * @param {Context} ctx
     * @param {AuditSubject & { outcome?: 'FAILED', reason?: string }} subject
     */
    async record(transaction, ctx, subject) {
      if (!transaction) throw new TypeError('audit.record needs the transaction of the change');
      await insert(ctx, { outcome: 'SUCCESS', ...subject }, transaction);
    },

    /**
     * Records many successful changes at once, in the given order. Same rules as `record`.
     *
     * @param {import('sequelize').Transaction} transaction
     * @param {Context} ctx
     * @param {AuditSubject[]} subjects
     */
    async recordAll(transaction, ctx, subjects) {
      if (!transaction) throw new TypeError('audit.recordAll needs the transaction of the changes');
      await models.AuditEntry.bulkCreate(
        subjects.map((subject) => toRow(ctx, { ...subject, outcome: 'SUCCESS' })),
        { transaction },
      );
    },

    /**
     * Runs a critical change in one transaction. If a business rule refuses it
     * (`AppError`), the transaction rolls back and the refusal is then recorded
     * on its own, so the evidence survives (FR-U3).
     *
     * @template T
     * @param {Context} ctx
     * @param {AuditSubject} attempt Describes the attempt if it is refused.
     * @param {(transaction: import('sequelize').Transaction) => Promise<T>} work
     * @returns {Promise<T>}
     */
    async guard(ctx, attempt, work) {
      try {
        return await sequelize.transaction(work);
      } catch (error) {
        if (error instanceof AppError) await recordRefusal(ctx, attempt, error);
        throw error;
      }
    },
  };
}
