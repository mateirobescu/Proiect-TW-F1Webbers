/**
 * What somebody picked at one event, as plain data. It lives on the event page
 * and reserves nothing; seats are kept once checkout starts.
 *
 * @typedef {{ seats: string[], places: Record<string, number> }} Picks
 *   `seats` are seat keys of the map, `places` counts standing places per section.
 */

/** @type {Picks} */
export const NO_PICKS = { seats: [], places: {} };

/** How many places were picked, seats and standing ones together. */
export const placesIn = ({ seats, places }) => Object.values(places).reduce((sum, n) => sum + n, seats.length);

/**
 * What is left of the picks after others bought or started checkout.
 *
 * @param {Picks} picks
 * @param {Map<string, string>} states Seat key → `FREE`, `HELD` or `TAKEN`.
 * @param {Array<{ id: string, available: number }>} sections
 * @returns {Picks}
 */
export function stillFree(picks, states, sections) {
  const available = new Map(sections.map((section) => [section.id, section.available]));
  return {
    seats: picks.seats.filter((key) => states.get(key) === 'FREE'),
    places: Object.fromEntries(
      Object.entries(picks.places)
        .map(([id, n]) => [id, Math.min(n, available.get(id) ?? 0)])
        .filter(([, n]) => n > 0),
    ),
  };
}
