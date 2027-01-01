import { QueryTypes } from 'sequelize';
import { AppError } from '../domain/errors.js';
import { eventStatus } from '../domain/events.js';
import { escapeLike } from './escapeLike.js';

const SORT_SQL = { startsAt: 'e.starts_at' };

/**
 * The tickets somebody has or had. Seats of an open, expired or cancelled
 * checkout are rows here too, but nobody ever got a ticket for them (FR-T1).
 * `status` alone does not tell: both a returned ticket and a cancelled checkout
 * are CANCELLED.
 */
const ISSUED = `t.owner_id = $ownerId AND t.status IN ('VALID', 'CANCELLED') AND r.confirmed_at IS NOT NULL`;

const FROM = `FROM tickets t
  JOIN reservations r ON r.id = t.reservation_id
  JOIN seats s ON s.id = t.seat_id
  JOIN events e ON e.id = t.event_id`;

const COLUMNS = `t.id, t.status, t.reservation_id AS "reservationId", t.checked_in_at AS "checkedInAt",
  t.price_cents AS "priceCents", s.row_label AS "rowLabel", s.seat_number AS "seatNumber",
  coalesce((SELECT section ->> 'name' FROM jsonb_array_elements(e.layout -> 'sections') section
             WHERE section ->> 'id' = s.section_id), s.section_id) AS "sectionName",
  e.id AS "eventId", e.title, e.venue, e.starts_at AS "startsAt", e.status AS "eventStatus"`;

/**
 * A person's own tickets (FR-T1). Nothing here writes.
 *
 * @param {{ sequelize: import('sequelize').Sequelize, clock: { now(): Date } }} deps
 */
export function createTicketService({ sequelize, clock }) {
  const select = (sql, bind) => sequelize.query(sql, { bind, type: QueryTypes.SELECT });

  const toView = ({ eventId, title, venue, startsAt, eventStatus: status, ...ticket }) => ({
    ...ticket,
    event: { id: eventId, title, venue, startsAt, status: eventStatus({ status, startsAt }, clock.now()) },
  });

  return {
    /**
     * Without the codes: whoever has a code has the ticket, and a list does not need them.
     *
     * @param {{ id: string }} actor
     * @param {{ q?: string, status?: string, sort: string, order: string, page: number, pageSize: number }} query
     *   `q` is part of the name of the event.
     */
    async list(actor, { q, status, sort, order, page, pageSize }) {
      const bind = { ownerId: actor.id, ...(status && { status }), ...(q && { q: `%${escapeLike(q)}%` }) };
      const where = `WHERE ${ISSUED} ${status ? 'AND t.status = $status' : ''} ${q ? 'AND e.title ILIKE $q' : ''}`;
      const [rows, [{ count }]] = await Promise.all([
        select(
          `SELECT ${COLUMNS} ${FROM} ${where}
            ORDER BY ${SORT_SQL[sort]} ${order === 'desc' ? 'DESC' : 'ASC'}, e.id,
                     s.section_id, length(s.row_label), s.row_label, s.seat_number, t.id
            LIMIT $limit OFFSET $offset`,
          { ...bind, limit: pageSize, offset: (page - 1) * pageSize },
        ),
        select(`SELECT count(*)::int AS count ${FROM} ${where}`, bind),
      ]);
      return { data: rows.map(toView), page, pageSize, total: count };
    },

    /**
     * One ticket, with its code while it is valid.
     * @throws {AppError} `NOT_FOUND`, also for other people's tickets (FR-T2)
     */
    async get(actor, id) {
      const [row] = await select(
        `SELECT ${COLUMNS}, CASE WHEN t.status = 'VALID' THEN t.code END AS code
           ${FROM} WHERE ${ISSUED} AND t.id = $id`,
        { ownerId: actor.id, id },
      );
      if (!row) throw new AppError('NOT_FOUND', 'Ticket not found');
      return toView(row);
    },
  };
}
