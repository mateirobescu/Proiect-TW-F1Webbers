import { createHmac, randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { Op, UniqueConstraintError } from 'sequelize';
import { AppError } from '../domain/errors.js';

/**
 * OWASP's minimum for argon2id. The library's own default takes 64 MB for every login,
 * so a few at once would fill a small server. Older hashes keep working: each names its cost.
 */
const HASHING = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

const invalidCredentials = () => new AppError('INVALID_CREDENTIALS', 'Wrong e-mail or password');

/** The only user fields that leave the server for the account's owner. */
const publicUser = ({ id, email, firstName, lastName, role }) => ({ id, email, firstName, lastName, role });

/**
 * Accounts and sessions (requirements FR-A1 to FR-A4, decision D3).
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize,
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   settings: ReturnType<import('./settings.js').createSettingsService>,
 *   clock: { now(): Date },
 *   config: { sessionSecret: string, sessionTtlHours: number },
 * }} deps
 */
export function createAuthService({ sequelize, models, audit, settings, clock, config }) {
  const { User, Session } = models;

  /** The cookie holds the token; the database holds only this keyed hash. */
  const hashToken = (token) => createHmac('sha256', config.sessionSecret).update(token).digest('hex');

  /** @returns {Promise<{ token: string, expiresAt: Date }>} */
  async function startSession(userId, transaction) {
    const token = randomBytes(32).toString('base64url');
    const createdAt = clock.now();
    const expiresAt = new Date(createdAt.getTime() + config.sessionTtlHours * 3_600_000);
    await Session.create({ userId, tokenHash: hashToken(token), createdAt, expiresAt }, { transaction });
    return { token, expiresAt };
  }

  // Verified when the e-mail is unknown, so both failures take equally long.
  let decoyHash;
  const getDecoyHash = () => (decoyHash ??= argon2.hash(randomBytes(16), HASHING));

  return {
    /**
     * Creates an ATTENDEE account and signs it in.
     * @param {{ requestId?: string }} ctx
     * @param {{ firstName: string, lastName: string, email: string, password: string }} input
     * @param {{ evenIfClosed?: boolean }} [options] For the command line: it may add accounts
     *   while an admin keeps sign-up closed for visitors (FR-M4).
     * @throws {AppError} `REGISTRATION_CLOSED`, `EMAIL_TAKEN`
     */
    async register({ requestId }, { firstName, lastName, email, password }, { evenIfClosed = false } = {}) {
      // Asked twice: here, to hash nothing for robots, and again with the new row.
      if (!evenIfClosed) await settings.assertRegistrationOpen();
      const passwordHash = await argon2.hash(password, HASHING);
      try {
        return await sequelize.transaction(async (transaction) => {
          if (!evenIfClosed) await settings.assertRegistrationOpen(transaction);
          const user = await User.create(
            { firstName, lastName, email, passwordHash, createdAt: clock.now() },
            { transaction },
          );
          await audit.record(transaction, { actor: user, requestId }, {
            action: 'USER_REGISTERED',
            targetType: 'user',
            targetId: user.id,
            details: { role: user.role },
          });
          return { user: publicUser(user), session: await startSession(user.id, transaction) };
        });
      } catch (error) {
        // The unique index decides, so two simultaneous sign-ups cannot both win.
        if (error instanceof UniqueConstraintError && 'email' in error.fields) {
          throw new AppError('EMAIL_TAKEN', 'An account with this e-mail already exists', [
            { field: 'body.email', issue: 'An account with this e-mail already exists' },
          ]);
        }
        throw error;
      }
    },

    /**
     * Unknown e-mail, wrong password and deactivated account all give the same
     * answer (FR-A4).
     * @param {{ email: string, password: string }} input
     * @throws {AppError} `INVALID_CREDENTIALS`
     */
    async login({ email, password }) {
      const found = await User.findOne({ where: { email } });
      const matches = await argon2.verify(found?.passwordHash ?? (await getDecoyHash()), password);
      if (!found || !matches) throw invalidCredentials();

      return sequelize.transaction(async (transaction) => {
        // Wait for a deactivation in progress, so it cannot miss this session.
        const user = await User.findByPk(found.id, { transaction, lock: transaction.LOCK.SHARE });
        if (!user?.isActive) throw invalidCredentials();
        return { user: publicUser(user), session: await startSession(user.id, transaction) };
      });
    },

    /** Revokes the session behind a cookie. Unknown tokens are ignored. */
    async logout(token) {
      await Session.update(
        { revokedAt: clock.now() },
        { where: { tokenHash: hashToken(token), revokedAt: null } },
      );
    },

    /**
     * Resolves a cookie to its user. The role is read on every request, so a
     * role change or deactivation applies at once.
     * @param {string} token
     * @returns {Promise<ReturnType<typeof publicUser> | null>}
     */
    async resolveSession(token) {
      const session = await Session.findOne({
        where: { tokenHash: hashToken(token), revokedAt: null, expiresAt: { [Op.gt]: clock.now() } },
        include: { model: User, as: 'user', where: { isActive: true } },
      });
      return session ? publicUser(session.user) : null;
    },
  };
}
