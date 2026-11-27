import { Op, col, fn, where as sqlWhere } from 'sequelize';
import { AppError } from '../domain/errors.js';
import { escapeLike } from './escapeLike.js';

const adminView = ({ id, email, firstName, lastName, role, isActive, createdAt }) => ({
  id,
  email,
  firstName,
  lastName,
  role,
  isActive,
  createdAt,
});

/** Names the change for the audit trail; a role change wins if both are sent. */
function actionFor({ role, isActive }) {
  if (role !== undefined) return 'USER_ROLE_CHANGED';
  return isActive ? 'USER_REACTIVATED' : 'USER_DEACTIVATED';
}

/**
 * User administration (requirements FR-A3, FR-M1).
 *
 * @param {{
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   clock: { now(): Date },
 * }} deps
 */
export function createUserService({ models, audit, clock }) {
  const { User, Session } = models;

  /** Applies changes to a locked user row and records one entry per change. */
  async function applyChanges(transaction, ctx, user, { role, isActive }) {
    const subject = { targetType: 'user', targetId: user.id };

    if (role !== undefined && role !== user.role) {
      const details = { before: { role: user.role }, after: { role } };
      await user.update({ role }, { transaction });
      await audit.record(transaction, ctx, { ...subject, action: 'USER_ROLE_CHANGED', details });
    }
    if (isActive !== undefined && isActive !== user.isActive) {
      const details = { before: { isActive: user.isActive }, after: { isActive } };
      await user.update({ isActive }, { transaction });
      if (!isActive) {
        await Session.update(
          { revokedAt: clock.now() },
          { where: { userId: user.id, revokedAt: null }, transaction },
        );
      }
      await audit.record(transaction, ctx, { ...subject, action: actionFor({ isActive }), details });
    }
    return adminView(user);
  }

  return {
    /**
     * `q` matches part of the e-mail or of the full name.
     *
     * @param {{ q?: string, role?: string, isActive?: boolean, sort: string, order: string, page: number, pageSize: number }} query
     * @returns {Promise<{ data: object[], page: number, pageSize: number, total: number }>}
     */
    async list({ q, role, isActive, sort, order, page, pageSize }) {
      const where = {};
      if (q) {
        const contains = { [Op.iLike]: `%${escapeLike(q)}%` };
        const fullName = fn('concat_ws', ' ', col('first_name'), col('last_name'));
        where[Op.or] = [{ email: contains }, sqlWhere(fullName, contains)];
      }
      if (role !== undefined) where.role = role;
      if (isActive !== undefined) where.isActive = isActive;

      const { rows, count } = await User.findAndCountAll({
        where,
        // The id breaks ties, so pages never repeat or skip a row.
        order: [[sort, order], ['id', 'asc']],
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      return { data: rows.map(adminView), page, pageSize, total: count };
    },

    /**
     * Changes a user's role, active state or both. Repeating a change that is
     * already in place succeeds without a new audit entry.
     *
     * Admins cannot change themselves, and the rows of all active admins are
     * locked first. Two admins demoting each other therefore take turns, and
     * the second is refused: at least one admin always remains.
     *
     * @param {import('./audit.js').Context} ctx
     * @param {string} userId
     * @param {{ role?: string, isActive?: boolean }} changes
     * @throws {AppError} `FORBIDDEN`, `NOT_FOUND`
     */
    async update(ctx, userId, changes) {
      const attempt = {
        action: actionFor(changes),
        targetType: 'user',
        targetId: userId,
        details: { requested: changes },
      };
      return audit.guard(ctx, attempt, async (transaction) => {
        const locked = await User.findAll({
          where: { [Op.or]: [{ id: userId }, { role: 'ADMIN', isActive: true }] },
          order: [['id', 'asc']],
          lock: transaction.LOCK.NO_KEY_UPDATE,
          transaction,
        });
        const actorIsAdmin = locked.some(
          (user) => user.id === ctx.actor?.id && user.role === 'ADMIN' && user.isActive,
        );
        if (!actorIsAdmin) throw new AppError('FORBIDDEN', 'Only an admin can change users');
        if (userId === ctx.actor.id) {
          throw new AppError('FORBIDDEN', 'You cannot change your own role or status');
        }
        const target = locked.find((user) => user.id === userId);
        if (!target) throw new AppError('NOT_FOUND', 'User not found');
        return applyChanges(transaction, ctx, target, changes);
      });
    },

    /**
     * Makes a registered account an admin, acting as the system. Only the
     * command line calls this: it is how the first admin comes to exist.
     *
     * @param {string} email
     * @throws {AppError} `NOT_FOUND`
     */
    async grantAdmin(email) {
      return User.sequelize.transaction(async (transaction) => {
        const user = await User.findOne({
          where: { email },
          lock: transaction.LOCK.NO_KEY_UPDATE,
          transaction,
        });
        if (!user) throw new AppError('NOT_FOUND', `No account with e-mail ${email}`);
        return applyChanges(transaction, { actor: null }, user, { role: 'ADMIN' });
      });
    },
  };
}
