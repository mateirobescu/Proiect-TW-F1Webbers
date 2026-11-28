/**
 * Turns a seat layout into positions on a plane (requirements FR-L4). One unit
 * is the width of one seat; the stage is at the top. The layout is the only
 * source: rows sit where their `offset` puts them, sections are stacked from
 * front to back. The gentle curve is decoration and carries no information.
 */
const ROW_GAP = 1.2;
const SECTION_GAP = 2.7;
const SIDE = 1.8; // room for the row labels
const STAGE_HEIGHT = 1.5;
const PIT_HEIGHT = 3;
const MIN_WIDTH = 10;

/** Same form as the server's seat names, e.g. `A-B-7`. */
export const seatKey = ({ sectionId, rowLabel, seatNumber }) => `${sectionId}-${rowLabel}-${seatNumber}`;

const extent = (section) => ({
  left: Math.min(...section.rows.map((row) => row.offset ?? 0)),
  right: Math.max(...section.rows.map((row) => (row.offset ?? 0) + row.seats)),
});

/** @param {{ sections: Array<object> }} layout A valid layout. */
export function layoutGeometry(layout) {
  const seated = layout.sections.filter((section) => section.type === 'SEATED').map(extent);
  const span = Math.max(MIN_WIDTH, ...seated.map(({ left, right }) => right - left));
  const width = span + 2 * SIDE;
  const middle = width / 2;
  const depth = Math.min(span * 0.12, 4);

  const lift = (x) => depth * ((x - middle) / (span / 2)) ** 2;
  /** A point `x` along a line that is `y` low in the middle and curves up to the sides. */
  const at = (x, y) => ({
    x,
    y: y - lift(x),
    angle: (Math.atan((-2 * depth * (x - middle)) / (span / 2) ** 2) * 180) / Math.PI,
  });
  /** A band between two such lines, as an SVG path. A parabola is one quadratic curve. */
  const band = (halfWidth, top, bottom) => {
    const [x1, x2] = [middle - halfWidth, middle + halfWidth];
    const up = lift(x1);
    return `M${x1} ${top - up}Q${middle} ${top + up} ${x2} ${top - up}V${bottom - up}Q${middle} ${bottom + up} ${x1} ${bottom - up}Z`;
  };

  // The stage and the first row curve up at the sides; start low enough for both to fit.
  const stageHalf = span * 0.27;
  let y = Math.max(STAGE_HEIGHT + lift(middle + stageHalf) + 0.1, depth - SECTION_GAP + 1);
  const stage = { path: band(stageHalf, y - STAGE_HEIGHT, y), x: middle, y: y - STAGE_HEIGHT / 2 };
  y -= 0.3;

  const rows = [];
  const sections = layout.sections.map((section) => {
    const title = { x: middle, y: y + 1.35 };
    y += SECTION_GAP;
    if (section.type === 'STANDING') {
      const top = y - 0.5;
      y += PIT_HEIGHT - 0.5;
      return { section, title, pit: { path: band(span * 0.35, top, y), x: middle, y: (top + y) / 2 } };
    }
    const { left, right } = extent(section);
    const start = middle - (right - left) / 2 - left;
    section.rows.forEach((row, i) => {
      if (i > 0) y += ROW_GAP;
      const first = start + (row.offset ?? 0) + 0.5;
      const line = y;
      rows.push({
        id: `${section.id}-${row.label}`,
        label: row.label,
        ends: [at(first - 1.1, line), at(first + row.seats + 0.1, line)],
        seats: Array.from({ length: row.seats }, (_, n) => {
          const seat = { sectionId: section.id, rowLabel: row.label, seatNumber: n + 1 };
          return { ...seat, key: seatKey(seat), section, ...at(first + n, line) };
        }),
      });
    });
    return { section, title };
  });

  return { width, height: y + 1, stage, sections, rows };
}

/**
 * The seat an arrow key leads to: along the row, or to the nearest seat of the
 * next row.
 *
 * @param {ReturnType<typeof layoutGeometry>['rows']} rows
 * @param {string} key Current seat.
 * @param {string} arrow `ArrowLeft`, `ArrowRight`, `ArrowUp` (towards the stage) or `ArrowDown`.
 * @returns {string} Key of the seat to focus; the same one at an edge.
 */
export function neighbour(rows, key, arrow) {
  const r = rows.findIndex((row) => row.seats.some((seat) => seat.key === key));
  if (r < 0) return key;
  const s = rows[r].seats.findIndex((seat) => seat.key === key);
  if (arrow === 'ArrowLeft') return rows[r].seats[s - 1]?.key ?? key;
  if (arrow === 'ArrowRight') return rows[r].seats[s + 1]?.key ?? key;
  const target = rows[r + (arrow === 'ArrowUp' ? -1 : 1)];
  if (!target) return key;
  const { x } = rows[r].seats[s];
  return target.seats.reduce((best, seat) => (Math.abs(seat.x - x) < Math.abs(best.x - x) ? seat : best)).key;
}
