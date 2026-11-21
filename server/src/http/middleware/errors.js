import { AppError } from '../../domain/errors.js';

/**
 * Builds the standard error body: `{ error: { code, message, details, requestId } }`.
 *
 * @param {import('express').Request} req
 * @param {{ code: string, message: string, details?: Array<object> }} error
 */
function envelope(req, { code, message, details = [] }) {
  return { error: { code, message, details, requestId: req.id } };
}

/**
 * Picks what is safe to log. Database errors also carry the SQL text and its
 * parameters, which can include password or token hashes.
 */
function describe(err) {
  return { name: err?.name, message: err?.message, code: err?.original?.code, stack: err?.stack };
}

/** Answers unknown routes with the standard 404 envelope. */
export function notFoundHandler(req, res) {
  res.status(404).json(envelope(req, { code: 'NOT_FOUND', message: 'Route not found' }));
}

/**
 * Central error handler. Expected failures (`AppError`) and body-parser errors
 * are mapped to stable codes; anything else is a bug: it is logged with the
 * request id and answered with a generic 500 (no stack trace, no internals).
 *
 * @param {{ error: (...args: unknown[]) => void }} logger
 * @returns {import('express').ErrorRequestHandler}
 */
export function createErrorHandler(logger) {
  // Express identifies error handlers by their 4-argument signature.
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json(envelope(req, err));
    }
    if (err?.type === 'entity.parse.failed') {
      return res
        .status(400)
        .json(envelope(req, { code: 'VALIDATION_ERROR', message: 'Request body is not valid JSON' }));
    }
    if (err?.type === 'entity.too.large') {
      return res
        .status(413)
        .json(envelope(req, { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large' }));
    }

    logger.error({ requestId: req.id, route: `${req.method} ${req.path}`, error: describe(err) });
    return res
      .status(500)
      .json(envelope(req, { code: 'INTERNAL_ERROR', message: 'Something went wrong' }));
  };
}
