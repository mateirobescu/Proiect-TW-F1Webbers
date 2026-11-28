import { describe, expect, it } from 'vitest';
import { countSeats, createLayoutSchema } from '../src/index.js';

const schema = createLayoutSchema({ maxCapacity: 1000 });

const validLayout = () => ({
  version: 1,
  sections: [
    {
      id: 'A',
      name: 'Orchestra',
      type: 'SEATED',
      price: 5000,
      rows: [
        { label: 'A', seats: 12 },
        { label: 'B', seats: 14, offset: -1 },
      ],
    },
    { id: 'P', name: 'Pit', type: 'STANDING', price: 3000, capacity: 200 },
  ],
});

describe('layout schema (FR-L1, FR-L2)', () => {
  it('FR-L1: accepts the documented example and applies the default offset', () => {
    const result = schema.safeParse(validLayout());
    expect(result.success).toBe(true);
    expect(result.data.sections[0].rows[0].offset).toBe(0);
  });

  it('FR-L1: counts seated and standing seats', () => {
    expect(countSeats(validLayout())).toBe(12 + 14 + 200);
  });

  it('FR-L2: rejects an unknown section type', () => {
    const layout = validLayout();
    layout.sections[1].type = 'BALCONY';
    expect(schema.safeParse(layout).success).toBe(false);
  });

  it('FR-L2: rejects zero or negative seat counts', () => {
    const layout = validLayout();
    layout.sections[0].rows[0].seats = 0;
    expect(schema.safeParse(layout).success).toBe(false);
  });

  it('FR-L2: rejects duplicate section ids with a field-level path', () => {
    const layout = validLayout();
    layout.sections[1].id = 'A';
    const result = schema.safeParse(layout);
    expect(result.success).toBe(false);
    expect(result.error.issues[0].path).toEqual(['sections', 1, 'id']);
  });

  it('FR-L2: rejects duplicate row labels inside a section', () => {
    const layout = validLayout();
    layout.sections[0].rows[1].label = 'A';
    const result = schema.safeParse(layout);
    expect(result.success).toBe(false);
    expect(result.error.issues[0].path).toEqual(['sections', 0, 'rows', 1, 'label']);
  });

  it('FR-L2: rejects a layout over MAX_CAPACITY', () => {
    const small = createLayoutSchema({ maxCapacity: 100 });
    const result = small.safeParse(validLayout());
    expect(result.success).toBe(false);
    expect(result.error.issues[0].message).toMatch(/limit is 100/);
  });

  it('FR-L2: rejects a non-integer price and an unsupported version', () => {
    const layout = validLayout();
    layout.sections[0].price = 10.5;
    expect(schema.safeParse(layout).success).toBe(false);
    expect(schema.safeParse({ ...validLayout(), version: 2 }).success).toBe(false);
  });
});
