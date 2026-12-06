import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createHoldSchema } from '../src/index.js';

const schema = createHoldSchema({ maxSeatsPerReservation: 4 });
const issue = (body) => schema.safeParse(body).error?.issues[0].message;
const seat = randomUUID();
const pit = (quantity) => ({ sectionId: 'P', quantity });

describe('hold request', () => {
  it('takes seats, places or both, up to the limit', () => {
    expect(schema.parse({ seatIds: [seat] })).toEqual({ seatIds: [seat], places: [] });
    expect(schema.parse({ places: [pit(4)] })).toEqual({ seatIds: [], places: [pit(4)] });
    expect(issue({ seatIds: [seat], places: [pit(3)] })).toBeUndefined();
    expect(issue({ seatIds: [seat], places: [pit(4)] })).toBe('Choose at most 4 seats');
    expect(issue({ places: [pit(5)] })).toBe('Choose at most 4 seats');
  });

  it('refuses nothing, repeats and unknown fields', () => {
    expect(issue({})).toBe('Choose at least one seat');
    expect(issue({ seatIds: [seat, seat] })).toBe('Choose each seat once');
    expect(issue({ places: [pit(1), pit(1)] })).toBe('Name each section once');
    expect(issue({ places: [pit(0)] })).toBeDefined();
    expect(issue({ seatIds: ['A-A-1'] })).toBeDefined();
    expect(issue({ seatIds: [seat], price: 1 })).toBeDefined();
  });
});
