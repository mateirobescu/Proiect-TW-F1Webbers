/** Pure seat-layout logic (requirements §4.9). The schema itself lives in `shared/`. */

/**
 * Lists the seats a valid layout describes, in reading order. Standing zones
 * become numbered places without a row (FR-L1).
 *
 * @param {{ sections: Array<object> }} layout
 * @returns {Array<{ sectionId: string, rowLabel: string, seatNumber: number, priceCents: number }>}
 */
export function materialize(layout) {
  const seats = [];
  for (const section of layout.sections) {
    const rows = section.type === 'STANDING' ? [{ label: '', seats: section.capacity }] : section.rows;
    for (const row of rows) {
      for (let seatNumber = 1; seatNumber <= row.seats; seatNumber += 1) {
        seats.push({ sectionId: section.id, rowLabel: row.label, seatNumber, priceCents: section.price });
      }
    }
  }
  return seats;
}

/** Position of a seat within its event, e.g. `A-B-7`, or `P-31` in a standing zone. */
export function seatKey({ sectionId, rowLabel, seatNumber }) {
  return [sectionId, rowLabel, seatNumber].filter((part) => part !== '').join('-');
}

/**
 * Compares the seats of two layouts.
 *
 * @param {object} before
 * @param {object} after
 * @returns {{ added: object[], removed: object[], repriced: object[] }} `materialize` rows.
 */
export function compareSeats(before, after) {
  const old = new Map(materialize(before).map((seat) => [seatKey(seat), seat]));
  const added = [];
  const repriced = [];
  for (const seat of materialize(after)) {
    const key = seatKey(seat);
    const previous = old.get(key);
    if (!previous) added.push(seat);
    else if (previous.priceCents !== seat.priceCents) repriced.push(seat);
    old.delete(key);
  }
  return { added, removed: [...old.values()], repriced };
}
