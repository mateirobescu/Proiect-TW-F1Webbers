import { AppError } from '../../domain/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function originHost(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return null; // "null" and malformed origins never match
  }
}

/**
 * CSRF guard: refuses state-changing requests that a browser sent from another
 * site. Browsers always add `Origin` to those and scripts cannot forge it.
 * Requests without `Origin` (curl, tests) carry no victim's cookie.
 */
export function sameOrigin(req, res, next) {
  const { origin, host } = req.headers;
  if (SAFE_METHODS.has(req.method) || origin === undefined || originHost(origin) === host) return next();
  return next(new AppError('FORBIDDEN', 'Cross-site request refused'));
}
