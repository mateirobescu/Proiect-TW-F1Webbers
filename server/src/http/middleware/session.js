import { parse } from 'cookie';
import { AppError } from '../../domain/errors.js';

const COOKIE_NAME = 'sid';

/** @returns {string | undefined} The session token sent by the browser. */
export function readSessionToken(req) {
  return parse(req.headers.cookie ?? '')[COOKIE_NAME];
}

/**
 * Session cookie helpers (architecture.md §6). `httpOnly` keeps the token away
 * from scripts, `SameSite=Lax` off cross-site requests that change state.
 *
 * @param {{ env: string }} config
 */
export function createSessionCookie(config) {
  const options = { httpOnly: true, sameSite: 'lax', secure: config.env === 'production', path: '/' };
  return {
    /** @param {{ token: string, expiresAt: Date }} session */
    set: (res, session) => res.cookie(COOKIE_NAME, session.token, { ...options, expires: session.expiresAt }),
    clear: (res) => res.clearCookie(COOKIE_NAME, options),
  };
}

/**
 * Sets `req.user` to the signed-in user, or `null` for guests.
 * @param {ReturnType<import('../../services/auth.js').createAuthService>} auth
 */
export function authenticate(auth) {
  return async (req, res, next) => {
    const token = readSessionToken(req);
    req.user = token ? await auth.resolveSession(token) : null;
    next();
  };
}

/**
 * Lets only the given roles through: 401 for guests, 403 for other roles.
 * Ownership of a particular object is checked in the services.
 * @param {...string} roles
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new AppError('UNAUTHENTICATED', 'Please log in'));
    if (!roles.includes(req.user.role)) {
      return next(new AppError('FORBIDDEN', 'Your role does not allow this'));
    }
    return next();
  };
}
