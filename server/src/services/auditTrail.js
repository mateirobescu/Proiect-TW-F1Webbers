import { QueryTypes } from 'sequelize';
import { AppError } from '../domain/errors.js';
import { relationsTo } from '../domain/reservations.js';
import { escapeLike } from './escapeLike.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One entry with the present name of who acted. What happened comes from the log alone. */
const ENTRY_SQL = `
  SELECT a.id, a.occurred_at AS "occurredAt", a.action, a.outcome, a.reason, a.details,
         a.target_type AS "targetType", a.target_id AS "targetId", a.reservation_id AS "reservationId",
         a.event_id AS "eventId", a.request_id AS "requestId", a.actor_type AS "actorType", a.actor_id AS "actorId",
         concat_ws(' ', u.first_name, u.last_name) AS "actorName", u.email AS "actorEmail", u.role AS "actorRole"
    FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id`;

/**
 * Reads the audit trail: the history of a reservation or ticket, and the whole
 * log for admins (FR-U5, FR-U6). Entries are ordered by id, not by time: ids
 * follow the row locks, clocks may disagree (ADR 0002). Nothing here writes.
 *
 * @param {{ sequelize: import('sequelize').Sequelize }} deps
 */
export function createAuditTrailService({ sequelize }) {
  const select = (sql, bind = {}) => sequelize.query(sql, { bind, type: QueryTypes.SELECT });

  /** The reservation, if the actor may read its history. Otherwise not even that it exists (FR-T2). */
  async function readable(actor, reservationId, what) {
    const [row] = await select(
      `SELECT r.id, r.user_id AS "userId", e.id AS "eventId", e.title, e.layout, e.organizer_id AS "organizerId"
         FROM reservations r JOIN events e ON e.id = r.event_id WHERE r.id = $reservationId`,
      { reservationId },
    );
    if (!row || relationsTo(actor, row, row).length === 0) throw new AppError('NOT_FOUND', `${what} not found`);
    return row;
  }

  /** Who acted, from the reader's point of view. Only admins learn the names of outsiders. */
  function describeActor(reader, reservation, { actorType, actorId, actorName, actorRole }) {
    if (actorType === 'SYSTEM') return { kind: 'SYSTEM', name: null };
    const isOwner = actorId === reservation.userId;
    const name = reader.role === 'ADMIN' || isOwner || actorId === reader.id ? actorName || null : null;
    if (actorId === reader.id) return { kind: 'YOU', name };
    if (isOwner) return { kind: 'OWNER', name };
    if (actorId === reservation.organizerId) return { kind: 'ORGANIZER', name };
    return { kind: actorRole === 'ADMIN' ? 'ADMIN' : 'OTHER', name };
  }

  async function history(actor, reservation, condition = '', bind = {}) {
    const rows = await select(`${ENTRY_SQL} WHERE a.reservation_id = $reservationId ${condition} ORDER BY a.id`, {
      reservationId: reservation.id,
      ...bind,
    });
    return {
      reservationId: reservation.id,
      // Entries name seats by key, `A-B-7`; this gives the section its name.
      event: {
        id: reservation.eventId,
        title: reservation.title,
        sections: reservation.layout.sections.map(({ id, name }) => ({ id, name })),
      },
      entries: rows.map((row) => ({
        id: row.id,
        occurredAt: row.occurredAt,
        action: row.action,
        outcome: row.outcome,
        reason: row.reason,
        actor: describeActor(actor, reservation, row),
        target: { type: row.targetType, id: row.targetId },
        details: row.details,
      })),
    };
  }

  return {
    /**
     * Everything that happened to a reservation, its payments and its tickets.
     * @throws {AppError} `NOT_FOUND`, also for people who may not read it
     */
    async ofReservation(actor, id) {
      return history(actor, await readable(actor, id, 'Reservation'));
    },

    /**
     * The life of one ticket: its own entries and those of its reservation,
     * without the entries of the other tickets.
     * @throws {AppError} `NOT_FOUND`, also for people who may not read it
     */
    async ofTicket(actor, id) {
      const [ticket] = await select('SELECT reservation_id AS "reservationId" FROM tickets WHERE id = $id', { id });
      if (!ticket) throw new AppError('NOT_FOUND', 'Ticket not found');
      const reservation = await readable(actor, ticket.reservationId, 'Ticket');
      return history(actor, reservation, `AND (a.target_type <> 'ticket' OR a.target_id = $ticketId)`, { ticketId: id });
    },

    /**
     * The whole log, newest first unless asked otherwise.
     *
     * @param {object} query
     * @param {string} [query.actor] `system`, a user id, or part of a name or e-mail.
     * @param {string} [query.target] Id of a user, event, reservation, ticket or payment.
     *   An event or reservation also brings the entries that belong to it.
     * @param {string} [query.action]
     * @param {string} [query.outcome]
     * @param {string} [query.from]
     * @param {string} [query.to] Exclusive.
     */
    async search({ actor, target, action, outcome, from, to, order, page, pageSize }) {
      const conditions = [];
      const bind = {};
      const add = (condition, values) => {
        conditions.push(condition);
        Object.assign(bind, values);
      };
      if (actor?.toLowerCase() === 'system') add(`a.actor_type = 'SYSTEM'`);
      else if (actor && UUID.test(actor)) add('a.actor_id = $actor', { actor });
      else if (actor) {
        add(
          `a.actor_id IN (SELECT id FROM users
                           WHERE email ILIKE $actor OR concat_ws(' ', first_name, last_name) ILIKE $actor)`,
          { actor: `%${escapeLike(actor)}%` },
        );
      }
      if (target) add('(a.target_id = $target OR a.reservation_id = $target OR a.event_id = $target)', { target });
      if (action) add('a.action = $action', { action });
      if (outcome) add('a.outcome = $outcome', { outcome });
      if (from) add('a.occurred_at >= $from', { from });
      if (to) add('a.occurred_at < $to', { to });
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      const [rows, [{ count }]] = await Promise.all([
        select(
          `SELECT entry.*, e.title AS "eventTitle"
             FROM (${ENTRY_SQL} ${where} ORDER BY a.id ${order === 'asc' ? 'ASC' : 'DESC'}
                   LIMIT $limit OFFSET $offset) entry
             LEFT JOIN events e ON e.id = entry."eventId"
            ORDER BY entry.id ${order === 'asc' ? 'ASC' : 'DESC'}`,
          { ...bind, limit: pageSize, offset: (page - 1) * pageSize },
        ),
        select(`SELECT count(*)::int AS count FROM audit_log a ${where}`, bind),
      ]);
      const data = rows.map((row) => ({
        id: row.id,
        occurredAt: row.occurredAt,
        action: row.action,
        outcome: row.outcome,
        reason: row.reason,
        actor:
          row.actorType === 'SYSTEM'
            ? { kind: 'SYSTEM', id: null, name: null, email: null }
            : { kind: 'USER', id: row.actorId, name: row.actorName || null, email: row.actorEmail },
        target: { type: row.targetType, id: row.targetId },
        reservationId: row.reservationId,
        event: row.eventId && { id: row.eventId, title: row.eventTitle },
        requestId: row.requestId,
        details: row.details,
      }));
      return { data, page, pageSize, total: count };
    },
  };
}
