import { z } from 'zod';
import { createLayoutSchema } from './layout.js';
import { plainText } from './text.js';

/** Event schemas (requirements.md FR-E1, FR-E2), used by the API and the organizer form. */

export const EVENT_STATUSES = Object.freeze(['DRAFT', 'PUBLISHED', 'CLOSED', 'CANCELLED']);

/**
 * @param {{ maxCapacity: number }} options Platform limit on seats per event (`MAX_CAPACITY`).
 * @returns {{ create: import('zod').ZodType, update: import('zod').ZodType }}
 */
export function createEventSchemas({ maxCapacity }) {
  const create = z.strictObject({
    title: plainText({ min: 1, max: 200, missing: 'Enter a title' }),
    description: plainText({ max: 5000, multiline: true }).default(''),
    venue: plainText({ min: 1, max: 200, missing: 'Enter a venue' }),
    startsAt: z.iso.datetime({ offset: true, error: 'Enter a date and time' }),
    layout: createLayoutSchema({ maxCapacity }),
  });
  const update = z
    .strictObject({
      ...create.shape,
      // Without the default, which would erase the description of every partial update.
      description: create.shape.description.unwrap(),
    })
    .partial()
    .refine((changes) => Object.keys(changes).length > 0, { message: 'Provide at least one field' });
  return { create, update };
}
