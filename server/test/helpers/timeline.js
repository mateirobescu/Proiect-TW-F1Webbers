import { replayReservation } from '../../src/domain/auditReplay.js';
import { rows } from './db.js';

/**
 * Rebuilds the life of a reservation from `audit_log` and nothing else (AUD-5).
 * Throws if an entry does not continue from the state the entries before it left.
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
  const { status, tickets, payments } = replayReservation(
    entries.map(({ target_type: targetType, target_id: targetId, actor_id: actorId, ...entry }) => ({
      ...entry,
      targetType,
      targetId,
      actorId,
    })),
  );
  const statuses = (map) => Object.fromEntries([...map].map(([id, { status: value }]) => [id, value]));
  return { entries, reservation: status, tickets: statuses(tickets), payments: statuses(payments) };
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
