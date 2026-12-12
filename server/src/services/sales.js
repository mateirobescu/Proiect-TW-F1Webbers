import { countSeats } from '@f1/shared';
import { QueryTypes } from 'sequelize';
import { eventStatus } from '../domain/events.js';
import { escapeLike } from './escapeLike.js';
import { LIVE_TICKET, STATUS_NOW } from './liveSql.js';
import { findManagedEvent } from './managedEvent.js';

const SORT_SQL = { createdAt: 'r.created_at', totalCents: 'r.total_cents' };
const BUYER = `concat_ws(' ', u.first_name, u.last_name)`;

const sum = (sections, field) => sections.reduce((total, section) => total + section[field], 0);

/**
 * What an organizer sees of their event, and an admin of every event: its sales
 * and its reservations (FR-M2, FR-M3). Nothing here writes.
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize,
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   clock: { now(): Date },
 * }} deps
 */
export function createSalesService({ sequelize, models, clock }) {
  const select = (sql, bind) => sequelize.query(sql, { bind, type: QueryTypes.SELECT });

  const managed = (actor, eventId) =>
    findManagedEvent(models, actor, eventId, { refusal: 'Only the organizer of this event can see its sales' });

  return {
    /**
     * Seats and revenue, per section and in total. Revenue is what the valid
     * tickets cost their buyers; cancelled tickets do not count. `checkedIn` are the
     * confirmed seats whose ticket was used at the entrance.
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`
     */
    async summary(actor, eventId) {
      const event = await managed(actor, eventId);
      const now = clock.now();
      const rows = await select(
        `SELECT s.section_id AS id,
                count(*) FILTER (WHERE t.status = 'VALID')::int AS confirmed,
                count(*) FILTER (WHERE t.status = 'HELD')::int AS held,
                count(t.checked_in_at)::int AS "checkedIn",
                coalesce(sum(t.price_cents) FILTER (WHERE t.status = 'VALID'), 0)::float8 AS "revenueCents"
           FROM tickets t
           JOIN seats s ON s.id = t.seat_id
          WHERE t.event_id = $eventId AND ${LIVE_TICKET}
          GROUP BY s.section_id`,
        { eventId, now },
      );
      const sold = new Map(rows.map((row) => [row.id, row]));
      const sections = event.layout.sections.map(({ id, name, price, ...section }) => {
        const { confirmed = 0, held = 0, checkedIn = 0, revenueCents = 0 } = sold.get(id) ?? {};
        const total = countSeats({ sections: [section] });
        const available = total - confirmed - held;
        return { id, name, priceCents: price, total, confirmed, held, available, checkedIn, revenueCents };
      });
      const fields = ['total', 'confirmed', 'held', 'available', 'checkedIn', 'revenueCents'];
      const { id, title, venue, startsAt } = event;
      return {
        event: { id, title, venue, startsAt, status: eventStatus(event, now) },
        totals: Object.fromEntries(fields.map((field) => [field, sum(sections, field)])),
        sections,
      };
    },

    /**
     * Reservations of one event with their buyers. Ticket codes are left out:
     * whoever has a code has the ticket.
     *
     * @param {{ id: string, role: string }} actor
     * @param {string} eventId
     * @param {{ q?: string, status?: string, sort: string, order: string, page: number, pageSize: number }} query
     *   `q` is part of the buyer's name or e-mail.
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`
     */
    async reservations(actor, eventId, { q, status, sort, order, page, pageSize }) {
      const event = await managed(actor, eventId);
      const now = clock.now();
      const bind = {
        eventId,
        ...(status && { status, now }),
        ...(q && { q: `%${escapeLike(q)}%` }),
      };
      const from = `FROM reservations r JOIN users u ON u.id = r.user_id
                    WHERE r.event_id = $eventId
                    ${status ? `AND ${STATUS_NOW} = $status` : ''}
                    ${q ? `AND (u.email ILIKE $q OR ${BUYER} ILIKE $q)` : ''}`;
      const [rows, [{ count }]] = await Promise.all([
        select(
          `SELECT r.id, ${STATUS_NOW} AS status, r.total_cents AS "totalCents", r.created_at AS "createdAt",
                  EXISTS (SELECT 1 FROM tickets t WHERE t.reservation_id = r.id AND t.checked_in_at IS NOT NULL) AS used,
                  ${BUYER} AS "buyerName", u.email AS "buyerEmail",
                  (SELECT json_agg(json_build_object('sectionId', s.section_id, 'rowLabel', s.row_label,
                                                     'seatNumber', s.seat_number)
                                   ORDER BY s.section_id, length(s.row_label), s.row_label, s.seat_number)
                     FROM tickets t JOIN seats s ON s.id = t.seat_id WHERE t.reservation_id = r.id) AS seats
             ${from}
            ORDER BY ${SORT_SQL[sort]} ${order === 'desc' ? 'DESC' : 'ASC'}, r.id
            LIMIT $limit OFFSET $offset`,
          { ...bind, now, limit: pageSize, offset: (page - 1) * pageSize },
        ),
        select(`SELECT count(*)::int AS count ${from}`, bind),
      ]);
      const names = new Map(event.layout.sections.map(({ id, name }) => [id, name]));
      const data = rows.map(({ buyerName, buyerEmail, seats, used, ...row }) => ({
        ...row,
        buyer: { name: buyerName, email: buyerEmail },
        // The same rule as in domain/reservations.js, for the organizer and admins.
        canCancel: row.status === 'HELD' || (row.status === 'CONFIRMED' && event.startsAt > now && !used),
        seats: seats.map(({ sectionId, ...seat }) => ({ sectionName: names.get(sectionId) ?? sectionId, ...seat })),
      }));
      return { data, page, pageSize, total: count };
    },
  };
}
