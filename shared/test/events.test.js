import { describe, expect, it } from 'vitest';
import { createEventSchemas } from '../src/index.js';

const { create, update } = createEventSchemas({ maxCapacity: 100 });
const section = (overrides) => ({
  id: 'A',
  name: 'Stalls',
  type: 'SEATED',
  price: 5000,
  rows: [{ label: 'A', seats: 4 }],
  ...overrides,
});
const event = (overrides) => ({
  title: ' Concert ',
  venue: 'Sala Palatului, București',
  startsAt: '2027-03-01T19:00:00+02:00',
  layout: { version: 1, sections: [section()] },
  ...overrides,
});
const fields = (result) => result.error.issues.map((issue) => issue.path.join('.'));

describe('event schemas (FR-E1, FR-E2)', () => {
  it('trims the title and defaults the description', () => {
    expect(create.parse(event())).toMatchObject({ title: 'Concert', description: '' });
  });

  it('reports every invalid field at once', () => {
    const result = create.safeParse(event({ title: ' ', venue: '', startsAt: 'tomorrow' }));
    expect(fields(result)).toEqual(['title', 'venue', 'startsAt']);
  });

  it('allows line breaks in the description only', () => {
    expect(create.safeParse(event({ description: 'a\nb' })).success).toBe(true);
    expect(fields(create.safeParse(event({ title: 'a\nb' })))).toEqual(['title']);
  });

  it.each([
    ['a section name with NUL', { name: 'a\0b' }, 'layout.sections.0.name'],
    ['a price that would overflow', { price: 3_000_000_000 }, 'layout.sections.0.price'],
  ])('refuses %s', (_name, overrides, field) => {
    const layout = { version: 1, sections: [section(overrides)] };
    expect(fields(create.safeParse(event({ layout })))).toEqual([field]);
  });

  it('refuses fields nobody may set', () => {
    expect(create.safeParse(event({ status: 'PUBLISHED' })).success).toBe(false);
    expect(update.safeParse({ organizerId: 'x' }).success).toBe(false);
  });

  it('a partial update does not touch the description', () => {
    expect(update.parse({ title: 'New' })).toEqual({ title: 'New' });
    expect(update.safeParse({}).success).toBe(false);
  });
});
