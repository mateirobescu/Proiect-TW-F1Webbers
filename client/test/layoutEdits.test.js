import { createLayoutSchema } from '@f1/shared';
import { describe, expect, it } from 'vitest';
import { centreRows, newRow, newSection, nextLabel } from '../src/organizer/layoutEdits.js';

describe('layout editor helpers', () => {
  it('finds the next free label, past Z too', () => {
    const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
    expect(nextLabel(['A', 'C'])).toBe('B');
    expect(nextLabel(letters)).toBe('AA');
    expect(nextLabel([...letters, 'AA', 'AB'])).toBe('AC');
  });

  it('a new row copies the last one', () => {
    expect(newRow([{ label: 'A', seats: 7, offset: 1.5 }])).toEqual({ label: 'B', seats: 7, offset: 1.5 });
  });

  it('centres rows on the widest, ignoring half-typed ones', () => {
    const rows = [{ label: 'A', seats: 4 }, { label: 'B', seats: 10 }, { label: 'C', seats: null }];
    expect(centreRows(rows).map((row) => row.offset)).toEqual([3, 0, 5]);
  });

  it('new sections are valid once named', () => {
    const sections = [];
    for (const type of ['SEATED', 'STANDING']) sections.push({ ...newSection(type, sections), name: type });
    expect(createLayoutSchema({ maxCapacity: 100 }).safeParse({ version: 1, sections }).success).toBe(true);
  });
});
