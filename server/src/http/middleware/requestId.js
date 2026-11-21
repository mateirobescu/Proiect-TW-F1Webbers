import { randomUUID } from 'node:crypto';

/**
 * Assigns every request a fresh id, exposed as `req.id` and the `X-Request-Id`
 * response header. Incoming ids are ignored so clients cannot forge log keys.
 */
export function requestId(req, res, next) {
  req.id = randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}
