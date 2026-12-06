import { QueryTypes } from 'sequelize';

/** `:eventId` is one event, or NULL for all of them. */
const of = (table) => `(:eventId IS NULL OR ${table}.event_id = :eventId)`;

/** Each query lists what is wrong, so it must find nothing. */
const CHECKS = {
  'a seat has two live tickets': `SELECT seat_id FROM tickets WHERE ${of('tickets')} AND status IN ('HELD', 'VALID')
      GROUP BY seat_id HAVING count(*) > 1`,
  'more live tickets than seats': `SELECT 1 AS x WHERE (SELECT count(*) FROM tickets WHERE ${of('tickets')} AND status IN ('HELD', 'VALID'))
                       > (SELECT count(*) FROM seats WHERE ${of('seats')})`,
  'a ticket does not follow its reservation, or a reservation has none': `SELECT r.id, r.status, t.status AS ticket
       FROM reservations r LEFT JOIN tickets t ON t.reservation_id = r.id
      WHERE ${of('r')}
        AND t.status IS DISTINCT FROM CASE r.status WHEN 'CONFIRMED' THEN 'VALID' ELSE r.status END`,
  'the total differs from the tickets': `SELECT r.id FROM reservations r JOIN tickets t ON t.reservation_id = r.id
      WHERE ${of('r')} GROUP BY r.id HAVING r.total_cents <> sum(t.price_cents)`,
  'money was kept without tickets, or tickets given without money': `SELECT r.id, r.status FROM reservations r
      WHERE ${of('r')} AND r.total_cents > 0
        AND (SELECT count(*) FROM payments p WHERE p.reservation_id = r.id AND p.status = 'SUCCEEDED')
            <> CASE r.status WHEN 'CONFIRMED' THEN 1 ELSE 0 END`,
  'a used ticket was cancelled without its event': `SELECT t.id FROM tickets t JOIN events e ON e.id = t.event_id
      WHERE ${of('t')} AND t.checked_in_at IS NOT NULL AND t.status <> 'VALID' AND e.status <> 'CANCELLED'`,
  'the audit log and the data disagree': `SELECT * FROM (
       SELECT action, count(*)::int AS logged FROM audit_log
        WHERE ${of('audit_log')} AND event_id IS NOT NULL AND outcome = 'SUCCESS' AND target_type <> 'event' GROUP BY action
     ) l FULL JOIN (
       SELECT 'HOLD_CREATED' AS action, count(*)::int AS stored FROM reservations WHERE ${of('reservations')}
       UNION ALL
       SELECT 'HOLD_EXPIRED', count(*)::int FROM reservations WHERE ${of('reservations')} AND status = 'EXPIRED'
       UNION ALL
       SELECT 'RESERVATION_CONFIRMED', count(confirmed_at)::int FROM reservations WHERE ${of('reservations')}
       UNION ALL
       SELECT 'RESERVATION_CANCELLED', count(cancelled_at)::int FROM reservations WHERE ${of('reservations')}
       UNION ALL
       SELECT 'TICKET_ISSUED', count(r.confirmed_at)::int
         FROM tickets t JOIN reservations r ON r.id = t.reservation_id WHERE ${of('t')}
       UNION ALL
       SELECT 'TICKET_CANCELLED', count(*)::int
         FROM tickets t JOIN reservations r ON r.id = t.reservation_id
        WHERE ${of('t')} AND r.confirmed_at IS NOT NULL AND r.status = 'CANCELLED'
       UNION ALL
       SELECT 'TICKET_CHECKED_IN', count(checked_in_at)::int FROM tickets WHERE ${of('tickets')}
       UNION ALL
       SELECT 'PAYMENT_REQUESTED', count(*)::int
         FROM payments p JOIN reservations r ON r.id = p.reservation_id WHERE ${of('r')}
       UNION ALL
       SELECT 'PAYMENT_REFUNDED', count(*) FILTER (WHERE p.status = 'REFUNDED')::int
         FROM payments p JOIN reservations r ON r.id = p.reservation_id WHERE ${of('r')}
     ) s USING (action)
     WHERE action <> 'PAYMENT_SUCCEEDED' AND coalesce(logged, 0) IS DISTINCT FROM coalesce(stored, 0)`,
};

/**
 * The invariants of docs/testing.md §6.1, read from what is stored. The tests
 * check one event, the load test the whole database.
 *
 * @param {import('sequelize').Sequelize} db
 * @param {string | null} [eventId]
 * @returns {Promise<Array<{ invariant: string, found: object[] }>>} The broken ones.
 */
export async function brokenInvariants(db, eventId = null) {
  const broken = [];
  for (const [invariant, sql] of Object.entries(CHECKS)) {
    const found = await db.query(sql, { replacements: { eventId }, type: QueryTypes.SELECT });
    if (found.length > 0) broken.push({ invariant, found: found.slice(0, 5) });
  }
  return broken;
}
