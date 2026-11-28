/** Small pure helpers behind the layout editor. */

/** The next unused label: A, B, … Z, then AA, AB, … */
export function nextLabel(used) {
  const taken = new Set(used);
  for (let n = 0; ; n += 1) {
    const last = String.fromCharCode(65 + (n % 26));
    const label = n < 26 ? last : String.fromCharCode(64 + Math.floor(n / 26)) + last;
    if (!taken.has(label)) return label;
  }
}

export function newSection(type, sections) {
  const base = { id: nextLabel(sections.map((section) => section.id)), name: '', type, price: 5000 };
  return type === 'STANDING'
    ? { ...base, capacity: 50 }
    : { ...base, rows: [{ label: 'A', seats: 10, offset: 0 }] };
}

/** A new row behind the last one, with the same seats and position. */
export function newRow(rows) {
  const last = rows.at(-1);
  return { label: nextLabel(rows.map((row) => row.label)), seats: last?.seats ?? 10, offset: last?.offset ?? 0 };
}

/** Moves every row so that all of them share one middle. */
export function centreRows(rows) {
  const widest = Math.max(...rows.map((row) => row.seats || 0));
  return rows.map((row) => ({ ...row, offset: (widest - (row.seats || 0)) / 2 }));
}
