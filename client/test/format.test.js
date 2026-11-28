import { expect, it } from 'vitest';
import { formatAmount, listSeats } from '../src/lib/format.js';

it('names each section once', () => {
  const seat = (sectionName, rowLabel, seatNumber) => ({ sectionName, rowLabel, seatNumber });
  expect(listSeats([seat('Stalls', 'A', 1), seat('Stalls', 'A', 2), seat('Pit', '', 3)])).toBe('Stalls A1, A2; Pit 3');
});

it('shows a revenue of zero as money', () => {
  expect(formatAmount(0).replace(/\s/g, ' ')).toBe('RON 0');
  expect(formatAmount(12050).replace(/\s/g, ' ')).toBe('RON 120.50');
});
