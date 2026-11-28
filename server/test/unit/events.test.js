import { createLayoutSchema } from '@f1/shared';
import { describe, expect, it } from 'vitest';
import { assertEventAction, eventStatus } from '../../src/domain/events.js';
import { compareSeats, materialize, seatKey } from '../../src/domain/layout.js';
import { LAYOUT_TEMPLATES } from '../../src/domain/layoutTemplates.js';

const now = new Date('2027-01-15T12:00:00Z');
const future = new Date(now.getTime() + 1000);

describe('event state machine (requirements §6)', () => {
  it('FR-E5: a published event closes at its start time, to the instant', () => {
    expect(eventStatus({ status: 'PUBLISHED', startsAt: future }, now)).toBe('PUBLISHED');
    expect(eventStatus({ status: 'PUBLISHED', startsAt: now }, now)).toBe('CLOSED');
    expect(eventStatus({ status: 'DRAFT', startsAt: now }, now)).toBe('DRAFT');
    expect(eventStatus({ status: 'CANCELLED', startsAt: now }, now)).toBe('CANCELLED');
  });

  const allowed = {
    DRAFT: ['edit', 'delete', 'publish'],
    PUBLISHED: ['edit', 'cancel'],
    CLOSED: [],
    CANCELLED: [],
  };
  const cases = Object.keys(allowed).flatMap((status) =>
    ['edit', 'delete', 'publish', 'cancel'].map((action) => [status, action, allowed[status].includes(action)]),
  );
  it.each(cases)('%s: %s allowed = %s', (status, action, ok) => {
    const event =
      status === 'CLOSED' ? { status: 'PUBLISHED', startsAt: now } : { status, startsAt: future };
    const run = () => assertEventAction(action, event, now);
    if (ok) expect(run).not.toThrow();
    else expect(run).toThrow(expect.objectContaining({ code: 'INVALID_TRANSITION' }));
  });
});

describe('layout materialization (FR-L1)', () => {
  const layout = {
    sections: [
      { id: 'A', type: 'SEATED', price: 5000, rows: [{ label: 'A', seats: 2 }, { label: 'B', seats: 1 }] },
      { id: 'P', type: 'STANDING', price: 3000, capacity: 2 },
    ],
  };
  const keys = (seats) => seats.map(seatKey);

  it('yields exactly the expected seats and prices', () => {
    expect(keys(materialize(layout))).toEqual(['A-A-1', 'A-A-2', 'A-B-1', 'P-1', 'P-2']);
    expect(materialize(layout).map((seat) => seat.priceCents)).toEqual([5000, 5000, 5000, 3000, 3000]);
  });

  it('compares two layouts seat by seat', () => {
    const after = structuredClone(layout);
    after.sections[0].rows[0].seats = 1;
    after.sections[0].rows[1].seats = 2;
    after.sections[1].price = 1;
    const { added, removed, repriced } = compareSeats(layout, after);
    expect([keys(added), keys(removed), keys(repriced)]).toEqual([['A-B-2'], ['A-A-2'], ['P-1', 'P-2']]);
  });

  it.each(LAYOUT_TEMPLATES.map((template) => [template.id, template.layout]))(
    'FR-L3: template %s is a valid layout',
    (_id, template) => {
      const result = createLayoutSchema({ maxCapacity: 5000 }).safeParse(template);
      expect(result.error).toBeUndefined();
    },
  );
});
