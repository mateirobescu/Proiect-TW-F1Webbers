import { describe, expect, it } from 'vitest';
import { layoutGeometry, neighbour } from '../src/seatmap/geometry.js';

const layout = {
  version: 1,
  sections: [
    {
      id: 'A',
      name: 'Orchestra',
      type: 'SEATED',
      price: 5000,
      rows: [{ label: 'A', seats: 12, offset: 0 }, { label: 'B', seats: 14, offset: -1 }],
    },
    { id: 'P', name: 'Pit', type: 'STANDING', price: 3000, capacity: 200 },
    { id: 'C', name: 'Box', type: 'SEATED', price: 9000, rows: [{ label: 'A', seats: 2 }] },
  ],
};
const map = layoutGeometry(layout);
const seats = map.rows.flatMap((row) => row.seats);
const seat = (key) => seats.find((s) => s.key === key);

describe('layoutGeometry (FR-L4)', () => {
  it('draws every seat once, with the names the server uses', () => {
    expect(seats).toHaveLength(28);
    expect(new Set(seats.map((s) => s.key)).size).toBe(28);
    expect(seats[0].key).toBe('A-A-1');
  });

  it('the offset of the documented example centres its rows', () => {
    const middle = (row) => (row.seats[0].x + row.seats.at(-1).x) / 2;
    expect(middle(map.rows[0])).toBeCloseTo(map.width / 2);
    expect(middle(map.rows[1])).toBeCloseTo(map.width / 2);
    expect(seat('A-B-2').x).toBeCloseTo(seat('A-A-1').x);
  });

  it.each([
    ['the example', layout],
    ['one long row', { sections: [{ ...layout.sections[2], rows: [{ label: 'A', seats: 60 }] }] }],
    ['a single seat', { sections: [{ ...layout.sections[2], rows: [{ label: 'A', seats: 1 }] }] }],
  ])('%s: seats stay inside the picture and never overlap', (_name, value) => {
    const { rows, width, height, stage } = layoutGeometry(value);
    // The first point of the stage is its highest corner.
    expect(Number(stage.path.match(/^M\S+ (\S+)Q/)[1])).toBeGreaterThan(0);
    const all = rows.flatMap((row) => row.seats);
    for (const [i, a] of all.entries()) {
      expect(a.x).toBeGreaterThan(0.5);
      expect(a.x).toBeLessThan(width - 0.5);
      expect(a.y).toBeGreaterThan(0.5);
      expect(a.y).toBeLessThan(height - 0.5);
      for (const b of all.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.95);
    }
  });

  it('a layout with only standing places has no seats but still a picture', () => {
    const { rows, sections, height } = layoutGeometry({ sections: [layout.sections[1]] });
    expect(rows).toEqual([]);
    expect(sections[0].pit.path).toMatch(/^M/);
    expect(height).toBeGreaterThan(3);
  });
});

describe('neighbour (keyboard)', () => {
  it('moves along a row and stops at its ends', () => {
    expect(neighbour(map.rows, 'A-A-1', 'ArrowRight')).toBe('A-A-2');
    expect(neighbour(map.rows, 'A-A-1', 'ArrowLeft')).toBe('A-A-1');
    expect(neighbour(map.rows, 'A-A-12', 'ArrowRight')).toBe('A-A-12');
  });

  it('moves to the nearest seat of the next row, across sections', () => {
    expect(neighbour(map.rows, 'A-A-1', 'ArrowDown')).toBe('A-B-2');
    expect(neighbour(map.rows, 'A-B-1', 'ArrowDown')).toBe('C-A-1');
    expect(neighbour(map.rows, 'A-A-5', 'ArrowUp')).toBe('A-A-5');
  });
});
