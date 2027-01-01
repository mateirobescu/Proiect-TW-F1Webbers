import { AppError } from '../domain/errors.js';

const publicSettings = ({ registrationOpen }) => ({ registrationOpen });

/**
 * What admins set for the whole site (FR-M4): one row that always exists.
 *
 * @param {{
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   clock: { now(): Date },
 * }} deps
 */
export function createSettingsService({ models, audit, clock }) {
  const { Setting } = models;

  return {
    /** @returns {Promise<{ registrationOpen: boolean }>} */
    async get() {
      return publicSettings(await Setting.findOne());
    },

    /**
     * Opens or closes sign-up. Repeating it succeeds without a second audit entry.
     *
     * @param {import('./audit.js').Context} ctx
     * @param {{ registrationOpen: boolean }} changes
     */
    async update(ctx, { registrationOpen }) {
      return Setting.sequelize.transaction(async (transaction) => {
        const row = await Setting.findOne({ transaction, lock: transaction.LOCK.UPDATE });
        if (row.registrationOpen === registrationOpen) return publicSettings(row);
        await row.update({ registrationOpen, updatedAt: clock.now() }, { transaction });
        await audit.record(transaction, ctx, {
          action: registrationOpen ? 'REGISTRATION_OPENED' : 'REGISTRATION_CLOSED',
          targetType: 'setting',
          targetId: row.id,
          details: { before: { registrationOpen: !registrationOpen }, after: { registrationOpen } },
        });
        return publicSettings(row);
      });
    },

    /**
     * Within a transaction it also makes a closing wait for this sign-up, so once
     * sign-up is closed, no new account appears.
     *
     * @param {import('sequelize').Transaction} [transaction]
     * @throws {AppError} `REGISTRATION_CLOSED`
     */
    async assertRegistrationOpen(transaction) {
      const { registrationOpen } = await Setting.findOne({ transaction, lock: transaction?.LOCK.SHARE });
      if (!registrationOpen) {
        throw new AppError('REGISTRATION_CLOSED', 'New accounts cannot be created at the moment');
      }
    },
  };
}
