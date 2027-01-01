import { describe, expect, it } from 'vitest';
import { byEvent } from '../src/tickets/byEvent.js';

const ticket = (id, event) => ({ id, event: { id: event } });

describe('byEvent', () => {
  it('puts the tickets of one event together and keeps the order', () => {
    const [a, b, c] = [ticket(1, 'rock'), ticket(2, 'rock'), ticket(3, 'jazz')];
    expect(byEvent([a, b, c])).toEqual([
      { event: { id: 'rock' }, tickets: [a, b] },
      { event: { id: 'jazz' }, tickets: [c] },
    ]);
  });

  it('nothing gives nothing', () => {
    expect(byEvent([])).toEqual([]);
  });
});
