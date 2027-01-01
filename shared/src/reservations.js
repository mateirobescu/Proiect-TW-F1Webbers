import { z } from 'zod';

/** Reservation schemas (requirements.md FR-R1, FR-R2), used by the API and the event page. */

export const RESERVATION_STATUSES = Object.freeze(['HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED']);
/** Of tickets that were issued (FR-T1). The seats of a checkout have the status of the checkout, but are not tickets yet. */
export const TICKET_STATUSES = Object.freeze(['VALID', 'CANCELLED']);

/** Body of a payment. The token stands for a card that the buyer gave to the payment provider, not to us. */
export const confirmSchema = z
  .strictObject({ cardToken: z.string().regex(/^ctoken_[A-Za-z0-9_]{1,200}$/, 'Not a card token').optional() })
  .default({});

const unique = (values) => new Set(values).size === values.length;

/**
 * Body of a hold: seats chosen on the map, a number of places per section
 * (best available), or both.
 *
 * @param {{ maxSeatsPerReservation: number }} options
 */
export function createHoldSchema({ maxSeatsPerReservation: max }) {
  return z
    .strictObject({
      seatIds: z
        .array(z.uuid())
        .max(max, `Choose at most ${max} seats`)
        .refine(unique, 'Choose each seat once')
        .default([]),
      places: z
        .array(
          z.strictObject({
            sectionId: z.string().min(1).max(20),
            quantity: z.number().int().min(1).max(max, `Choose at most ${max} seats`),
          }),
        )
        .max(max, `Choose at most ${max} seats`)
        .refine((places) => unique(places.map(({ sectionId }) => sectionId)), 'Name each section once')
        .default([]),
    })
    .superRefine(({ seatIds, places }, ctx) => {
      const total = seatIds.length + places.reduce((sum, { quantity }) => sum + quantity, 0);
      if (total === 0) ctx.addIssue({ code: 'custom', path: ['seatIds'], message: 'Choose at least one seat' });
      if (total > max) {
        ctx.addIssue({ code: 'custom', path: ['seatIds'], message: `Choose at most ${max} seats` });
      }
    });
}
