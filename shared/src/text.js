import { z } from 'zod';

/**
 * Trimmed text without control characters, which PostgreSQL text and jsonb
 * cannot all store. Line breaks and tabs are allowed with `multiline`.
 *
 * @param {{ min?: number, max: number, missing?: string, multiline?: boolean }} options
 */
export function plainText({ min = 0, max, missing = 'Required', multiline = false }) {
  return z
    .string()
    .trim()
    .min(min, missing)
    .max(max, `Use at most ${max} characters`)
    .regex(multiline ? /^(?:\P{Cc}|[\n\r\t])*$/u : /^\P{Cc}*$/u, 'Contains an invalid character');
}
