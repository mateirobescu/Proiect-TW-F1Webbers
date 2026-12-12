import { rows } from './db.js';

/** Which status each action leaves behind, per kind of target. */
const PAYMENT_STATUS = {
  PAYMENT_REQUESTED: 'PENDING',
  PAYMENT_SUCCEEDED: 'SUCCEEDED',
  PAYMENT_FAILED: 'FAILED',
  PAYMENT_REFUNDED: 'REFUNDED',
};

/**
 * Rebuilds the life of a reservation from `audit_log` and nothing else (AUD-5):
 * replays its entries and returns where that ends. Throws if an entry does not
 * continue from the state the entries before it left.
 *
 * @returns {Promise<{ entries: object[], reservation: string, tickets: Record<string, string>, payments: Record<string, string> }>}
 *   `tickets` maps ids to statuses. A ticket is named in the log once it is issued.
 */
export async function reconstructTimeline(db, reservationId) {
  const entries = await rows(
    db,
    `SELECT id, occurred_at, actor_type, actor_id, action, target_type, target_id, outcome, reason, details
       FROM audit_log WHERE reservation_id = :reservationId ORDER BY id`,
    { reservationId },
  );
  let reservation;
  const tickets = {};
  const payments = {};
  for (const { action, outcome, details, target_type: type, target_id: id } of entries) {
    if (type === 'payment' && action === 'PAYMENT_FAILED') payments[id] = 'FAILED';
    if (outcome !== 'SUCCESS') continue;
    if (type === 'payment') {
      payments[id] = PAYMENT_STATUS[action];
      continue;
    }
    if (action === 'TICKET_CHECKED_IN') {
      if (tickets[id] !== 'VALID') throw new Error(`A ticket was used while ${tickets[id]}`);
      continue; // still VALID: only its owner may no longer cancel it
    }
    const current = type === 'ticket' ? (tickets[id] ?? 'HELD') : reservation;
    if (details.before !== current) throw new Error(`${action} starts from ${details.before}, but it was ${current}`);
    if (type === 'ticket') tickets[id] = details.after;
    else reservation = details.after;
  }
  return { entries, reservation, tickets, payments };
}

/** The same, read from the tables, to compare with. */
export async function storedState(db, reservationId) {
  const statuses = async (table) => {
    const found = await rows(db, `SELECT id, status FROM ${table} WHERE reservation_id = :reservationId`, { reservationId });
    return Object.fromEntries(found.map(({ id, status }) => [id, status]));
  };
  const [{ status }] = await rows(db, 'SELECT status FROM reservations WHERE id = :reservationId', { reservationId });
  return { reservation: status, tickets: await statuses('tickets'), payments: await statuses('payments') };
}
