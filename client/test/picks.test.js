import { describe, expect, it } from 'vitest';
import { placesIn, stillFree } from '../src/picking/picks.js';

const picks = { seats: ['A-A-1', 'A-A-2'], places: { P: 3 } };

describe('picked seats', () => {
  it('counts seats and standing places together', () => {
    expect(placesIn(picks)).toBe(5);
  });

  it('drops what others took and what no longer exists', () => {
    const states = new Map([['A-A-1', 'HELD'], ['A-A-2', 'FREE']]);
    const left = (sections, from = picks) => stillFree(from, states, sections);
    expect(left([{ id: 'P', available: 2 }])).toEqual({ seats: ['A-A-2'], places: { P: 2 } });
    expect(left([{ id: 'P', available: 0 }]).places).toEqual({});
    expect(left([]).places).toEqual({});
    expect(left([], { seats: ['Z-Z-9'], places: {} }).seats).toEqual([]);
  });
});
