import { QueryTypes, Transaction } from 'sequelize';
import { replayEvent, replayReservation, replaySettings, replayUser } from '../domain/auditReplay.js';
import { seatKey } from '../domain/layout.js';

const BATCH = 1000;
const NOTHING = [];

const ENTRY = `id, action, outcome, target_type AS "targetType", target_id AS "targetId", actor_id AS "actorId",
               reservation_id AS "reservationId", details`;

/** What the tables say, in the shape of the replays of domain/auditReplay.js. */
const STORED = {
  reservation: `SELECT r.id, r.status, r.user_id AS "userId", r.total_cents AS "totalCents", r.cancelled_by AS "cancelledBy",
                       r.confirmed_at IS NOT NULL AS issued,
                       (SELECT json_agg(json_build_object('id', t.id, 'status', t.status, 'usedBy', t.checked_in_by,
                          'sectionId', s.section_id, 'rowLabel', s.row_label, 'seatNumber', s.seat_number))
                          FROM tickets t JOIN seats s ON s.id = t.seat_id WHERE t.reservation_id = r.id) AS tickets,
                       (SELECT json_agg(json_build_object('id', p.id, 'status', p.status, 'amountCents', p.amount_cents))
                          FROM payments p WHERE p.reservation_id = r.id) AS payments
                  FROM reservations r`,
  event: `SELECT e.id, e.status, e.organizer_id AS "organizerId", e.title, e.venue, e.description,
                 e.starts_at AS "startsAt", (SELECT count(*)::int FROM seats s WHERE s.event_id = e.id) AS seats
            FROM events e`,
  user: 'SELECT u.id, u.role, u.is_active AS "isActive" FROM users u',
  setting: 'SELECT s.id, s.registration_open AS "registrationOpen" FROM settings s',
};

/** Describes every difference between two flat objects, as `what` of `said`. */
function* differences(what, said, stored) {
  for (const [field, value] of Object.entries(said)) {
    if (value !== stored[field]) yield `${what}${field} is ${stored[field]}, but the log says ${value}`;
  }
}

function* compareReservation(entries, stored) {
  const { tickets, payments, seats, ...said } = replayReservation(entries);
  yield* differences('', said, stored);

  const storedSeats = (stored.tickets ?? NOTHING).map(seatKey).sort().join(', ');
  const saidSeats = [...seats].sort().join(', ');
  if (storedSeats !== saidSeats) yield `seats are ${storedSeats || 'none'}, but the log says ${saidSeats || 'none'}`;

  // Before they are issued, tickets are not in the log one by one.
  for (const [what, log, rows] of [
    ['ticket', tickets, stored.issued ? stored.tickets : NOTHING],
    ['payment', payments, stored.payments],
  ]) {
    const left = new Map(log);
    for (const row of rows ?? NOTHING) {
      if (left.has(row.id)) yield* differences(`${what} ${row.id}: `, left.get(row.id), row);
      else yield `${what} ${row.id} is not in the log`;
      left.delete(row.id);
    }
    for (const id of left.keys()) yield `${what} ${id} is in the log, but not stored`;
  }
}

function* compareEvent(entries, stored) {
  const { seats, fields, ...said } = replayEvent(entries);
  yield* differences('', { ...said, seats: said.status === 'DRAFT' ? 0 : seats }, stored);
  yield* differences('', fields, { ...stored, startsAt: stored.startsAt.toISOString() });
}

function* compareUser(entries, stored) {
  yield* differences('', replayUser(entries), stored);
}

function* compareSetting(entries, stored) {
  yield* differences('', replaySettings(entries), stored);
}

const COMPARE = { reservation: compareReservation, event: compareEvent, user: compareUser, setting: compareSetting };

/** All problems of one row, or why its entries cannot be replayed. */
function problemsOf(kind, entries, stored) {
  // Settings start with the site itself; everything else with an entry.
  if (!entries && kind !== 'setting') return ['it is not in the log'];
  try {
    return [...COMPARE[kind](entries ?? NOTHING, stored)];
  } catch (error) {
    return [`its entries do not follow from each other: ${error.message}`];
  }
}

/**
 * Compares the whole audit log with the stored data: replays the entries of
 * every reservation, event and account and of the settings, and looks at where that ends. It finds
 * changes that left no entry, and entries that were changed, removed or made up.
 * It cannot find a change that was made in both places (ADR 0002).
 *
 * Reads one snapshot, so it can run while the application is in use.
 *
 * @param {import('sequelize').Sequelize} sequelize
 * @param {{ transaction?: import('sequelize').Transaction }} [options] To look at changes that are not committed.
 * @returns {Promise<{
 *   checked: { entries: number, reservation: number, event: number, user: number, setting: number },
 *   problems: Array<{ kind: 'reservation' | 'event' | 'user' | 'setting', id: string, problem: string }>,
 * }>}
 */
export async function checkAudit(sequelize, { transaction } = {}) {
  if (!transaction) {
    const snapshot = { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ, readOnly: true };
    return sequelize.transaction(snapshot, (opened) => checkAudit(sequelize, { transaction: opened }));
  }
  const select = (sql, bind = {}) => sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });
  const [{ entries }] = await select('SELECT count(*)::int AS entries FROM audit_log');
  const checked = { entries };
  const problems = [];

  for (const kind of Object.keys(STORED)) {
    // Payments and tickets are part of the story of their reservation.
    const column = kind === 'reservation' ? 'reservation_id' : 'target_id';
    const ofKind = kind === 'reservation' ? 'reservation_id IS NOT NULL' : `target_type = '${kind}'`;
    checked[kind] = 0;
    let last = '00000000-0000-0000-0000-000000000000';
    for (;;) {
      const rows = await select(`${STORED[kind]} WHERE ${kind[0]}.id > $last ORDER BY ${kind[0]}.id LIMIT ${BATCH}`, { last });
      if (rows.length === 0) break;
      last = rows.at(-1).id;
      checked[kind] += rows.length;
      const log = await select(
        `SELECT ${ENTRY}, ${column} AS about FROM audit_log WHERE ${ofKind} AND ${column} = ANY($ids::uuid[]) ORDER BY audit_log.id`,
        { ids: rows.map(({ id }) => id) },
      );
      const byRow = Map.groupBy(log, ({ about }) => about);
      for (const row of rows) {
        for (const problem of problemsOf(kind, byRow.get(row.id), row)) problems.push({ kind, id: row.id, problem });
      }
    }

    // Refused attempts may name anything, and a deleted draft is gone for good.
    const missing = await select(
      `SELECT DISTINCT ${column} AS id FROM audit_log a
        WHERE ${ofKind} AND outcome = 'SUCCESS'
          AND NOT EXISTS (SELECT 1 FROM ${kind}s x WHERE x.id = a.${column})
          AND NOT EXISTS (SELECT 1 FROM audit_log d WHERE d.target_id = a.${column} AND d.action = 'EVENT_DELETED' AND d.outcome = 'SUCCESS')`,
    );
    for (const { id } of missing) problems.push({ kind, id, problem: 'it is in the log, but not stored' });
  }
  return { checked, problems };
}
