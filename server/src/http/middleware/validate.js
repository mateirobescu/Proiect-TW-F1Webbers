import { z } from 'zod';
import { AppError } from '../../domain/errors.js';

/** What people type into a search field. PostgreSQL text cannot contain NUL, so refuse it here instead of failing there. */
export const searchText = z.string().trim().max(100).regex(/^[^\0]*$/, 'Contains an invalid character').optional();

/**
 * Validates the parts of a request (`params`, `query`, `headers`, `body`) with Zod schemas.
 * Parsed (and defaulted) values are stored on `req.valid`; handlers must read
 * from there, never from the raw request parts.
 *
 * @param {{ params?: import('zod').ZodType, query?: import('zod').ZodType, headers?: import('zod').ZodType, body?: import('zod').ZodType }} schemas
 * @returns {import('express').RequestHandler}
 * @throws {AppError} `VALIDATION_ERROR` with one `{ field, issue }` entry per problem.
 */
export function validate(schemas) {
  return (req, res, next) => {
    const details = [];
    const valid = {};

    for (const part of ['params', 'query', 'headers', 'body']) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(req[part]);
      if (result.success) {
        valid[part] = result.data;
      } else {
        for (const issue of result.error.issues) {
          details.push({ field: [part, ...issue.path].join('.'), issue: issue.message });
        }
      }
    }

    if (details.length > 0) {
      return next(new AppError('VALIDATION_ERROR', 'Request validation failed', details));
    }
    req.valid = valid;
    return next();
  };
}
