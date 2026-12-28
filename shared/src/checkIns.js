import { z } from 'zod';

/**
 * Body of a check-in. Accepts whatever a scanner reads, up to the longest QR
 * code there is: another QR code is not a mistake in the request, but not a
 * ticket. Spaces and capitals do not matter, for codes typed by hand.
 */
export const checkInSchema = z.strictObject({
  code: z
    .string()
    .max(4296, 'Code is too long')
    .transform((code) => code.replace(/\s/g, '').toLowerCase())
    .pipe(z.string().min(1, 'Enter the ticket code')),
});
