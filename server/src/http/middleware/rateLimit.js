import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { AppError } from '../../domain/errors.js';

/** One address may fail this many times more often than one account. */
const PER_IP_FACTOR = 5;

/**
 * Counters live in this process, so they reset on restart and are not shared
 * between instances.
 */
const build = (options) =>
  rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) =>
      next(new AppError('RATE_LIMITED', 'Too many attempts. Please try again later.')),
    ...options,
  });

/**
 * Limits how often one user may ask for a hold, so a script cannot grab seats
 * as fast as they are released. Run after the role check.
 *
 * @param {{ maxHoldRequestsPerMinute: number }} config
 */
export const createHoldLimiter = ({ maxHoldRequestsPerMinute }) =>
  build({ windowMs: 60_000, limit: maxHoldRequestsPerMinute, keyGenerator: (req) => req.user.id });

/**
 * Limits for the account endpoints (FR-A4).
 *
 * @param {{ loginMaxFailures: number, loginWindowSeconds: number }} config
 */
export function createAccountLimiters({ loginMaxFailures, loginWindowSeconds }) {
  const windowMs = loginWindowSeconds * 1000;

  return {
    /**
     * Failed logins only: per account and address against guessing one
     * password, per address against trying many accounts. Run after validation.
     */
    login: [
      build({ windowMs, limit: loginMaxFailures * PER_IP_FACTOR, skipSuccessfulRequests: true }),
      build({
        windowMs,
        limit: loginMaxFailures,
        skipSuccessfulRequests: true,
        keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${req.valid.body.email.toLowerCase()}`,
      }),
    ],
    /** Every sign-up counts: it costs a password hash and reveals used e-mails. */
    register: build({ windowMs, limit: loginMaxFailures * PER_IP_FACTOR }),
  };
}
