import { z } from 'zod';

/**
 * Query fields shared by every collection endpoint (requirements.md §9.2).
 *
 * @param {{ sortFields: string[], defaultSort: string, defaultOrder?: 'asc' | 'desc' }} options
 * @returns {Record<string, import('zod').ZodType>} Fields to spread into a query schema.
 */
export function pageQueryFields({ sortFields, defaultSort, defaultOrder = 'asc' }) {
  return {
    sort: z.enum(sortFields).default(defaultSort),
    order: z.enum(['asc', 'desc']).default(defaultOrder),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  };
}
