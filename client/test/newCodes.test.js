import { expect, it } from 'vitest';
import { createNewCodeFilter } from '../src/checkin/newCodes.js';

it('checks a ticket once while it stays in front of the camera', () => {
  const isNew = createNewCodeFilter(2000);
  expect(isNew('a', 0)).toBe(true);
  // Held still for ten seconds: still the same visit.
  for (let now = 150; now < 10_000; now += 150) expect(isNew('a', now)).toBe(false);
  expect(isNew('b', 10_000)).toBe(true);
  expect(isNew('a', 10_100)).toBe(true);
  expect(isNew('a', 12_000)).toBe(false);
  expect(isNew('a', 14_001)).toBe(true); // came back
});
