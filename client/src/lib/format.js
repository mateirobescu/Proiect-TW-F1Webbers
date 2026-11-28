/** Prices are integers in minor units everywhere; this is the only place that knows the currency. */
const CURRENCY = 'RON';
const money = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: CURRENCY,
  trailingZeroDisplay: 'stripIfInteger',
});
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short' });
const shortDate = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });
const preciseTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' });
const shortDateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export const currencyCode = CURRENCY;
export const formatPrice = (cents) => (cents === 0 ? 'No charge' : money.format(cents / 100));
/** A sum of money, where zero is a number like any other. */
export const formatAmount = (cents) => money.format(cents / 100);
export const formatPriceRange = (min, max) => (min === max ? formatPrice(min) : `From ${formatPrice(min)}`);
/** Dates are shown in the time zone of the reader's device. */
export const formatDateTime = (iso) => dateTime.format(new Date(iso));
export const formatShortDate = (iso) => shortDate.format(new Date(iso));
export const formatShortDateTime = (iso) => shortDateTime.format(new Date(iso));
/** With seconds, for logs. */
export const formatPreciseTime = (iso) => preciseTime.format(new Date(iso));
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** Seconds → `4:05`. */
export const formatDuration = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** "Orchestra, row A, seat 3", or "Pit, place 12" in a standing zone. */
export const seatName = ({ sectionName, rowLabel, seatNumber }) =>
  rowLabel ? `${sectionName}, row ${rowLabel}, seat ${seatNumber}` : `${sectionName}, place ${seatNumber}`;

/** Seats in section order → `Stalls A1, A2; Pit 3`, naming each section once. */
export function listSeats(seats) {
  const sections = new Map();
  for (const { sectionName, rowLabel, seatNumber } of seats) {
    sections.set(sectionName, [...(sections.get(sectionName) ?? []), `${rowLabel}${seatNumber}`]);
  }
  return [...sections].map(([name, places]) => `${name} ${places.join(', ')}`).join('; ');
}

/** ISO time → value of a `datetime-local` input, in the device's time zone. */
export function toLocalInput(iso) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

/** Value of a date or `datetime-local` input → ISO time, or `undefined` if it is not a date. */
export function fromLocalInput(value) {
  const date = new Date(value.includes('T') ? value : `${value}T00:00`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
