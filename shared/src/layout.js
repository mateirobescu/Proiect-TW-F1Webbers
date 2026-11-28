import { z } from 'zod';
import { plainText } from './text.js';

/**
 * Seat layout schema (requirements.md section 4.9, FR-L1/FR-L2).
 *
 * One definition of a valid layout, used by the API (authoritative) and by the
 * SPA (live preview and form feedback).
 */

const label = z.string().regex(/^[A-Za-z0-9]{1,8}$/, 'Use 1-8 letters or digits');

const number = z.number({ error: 'Enter a number' });

const sectionName = plainText({ min: 1, max: 60, missing: 'Name this section' });

/** Price per seat in minor currency units. The limit keeps totals far inside an SQL integer. */
const price = number.int().min(0, 'At least 0').max(10_000_000, 'Price is too high');

const rowSchema = z.object({
  label,
  seats: number.int('Use a whole number').min(1, 'At least 1').max(500, 'At most 500'),
  /** Horizontal shift in seat widths, so curved or staggered rows can be drawn. */
  offset: number.min(-20, 'At least -20').max(20, 'At most 20').default(0),
});

const seatedSectionSchema = z.object({
  id: label,
  name: sectionName,
  type: z.literal('SEATED'),
  price,
  rows: z.array(rowSchema).min(1).max(100),
});

const standingSectionSchema = z.object({
  id: label,
  name: sectionName,
  type: z.literal('STANDING'),
  price,
  capacity: number.int('Use a whole number').min(1, 'At least 1'),
});

const sectionSchema = z.discriminatedUnion('type', [seatedSectionSchema, standingSectionSchema]);

/**
 * Counts the seats a layout would materialize.
 * @param {{ sections: Array<object> }} layout A layout (not necessarily validated).
 * @returns {number} Total number of seats.
 */
export function countSeats(layout) {
  let total = 0;
  for (const section of layout.sections ?? []) {
    if (section.type === 'STANDING') {
      total += section.capacity ?? 0;
    } else {
      for (const row of section.rows ?? []) total += row.seats ?? 0;
    }
  }
  return total;
}

/**
 * Builds the layout schema for a given capacity limit.
 *
 * @param {{ maxCapacity: number }} options `maxCapacity` is the platform limit (`MAX_CAPACITY`).
 * @returns {import('zod').ZodType} A Zod schema; `safeParse` yields field-level issues.
 */
export function createLayoutSchema({ maxCapacity }) {
  return z
    .object({
      version: z.literal(1),
      sections: z.array(sectionSchema).min(1).max(50),
    })
    .superRefine((layout, ctx) => {
      const sectionIds = new Set();
      layout.sections.forEach((section, i) => {
        if (sectionIds.has(section.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['sections', i, 'id'],
            message: `Duplicate section id "${section.id}"`,
          });
        }
        sectionIds.add(section.id);

        if (section.type === 'SEATED') {
          const rowLabels = new Set();
          section.rows.forEach((row, j) => {
            if (rowLabels.has(row.label)) {
              ctx.addIssue({
                code: 'custom',
                path: ['sections', i, 'rows', j, 'label'],
                message: `Duplicate row label "${row.label}" in section "${section.id}"`,
              });
            }
            rowLabels.add(row.label);
          });
        }
      });

      const total = countSeats(layout);
      if (total > maxCapacity) {
        ctx.addIssue({
          code: 'custom',
          path: ['sections'],
          message: `Layout has ${total} seats; the limit is ${maxCapacity}`,
        });
      }
    });
}
