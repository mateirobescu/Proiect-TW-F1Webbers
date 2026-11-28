import { countSeats, createLayoutSchema } from '@f1/shared';
import { QueryTypes } from 'sequelize';
import { AppError } from '../domain/errors.js';
import { assertEventAction, canManageEvent, eventStatus } from '../domain/events.js';
import { compareSeats, materialize, seatKey } from '../domain/layout.js';
import { escapeLike } from './escapeLike.js';
import { LIVE_TICKET } from './liveSql.js';

/** Events with their seat count, price range and free seats. Needs `$now`. */
const EVENTS_WITH_SEATS = `
  events e
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS total, min(s.price_cents) AS min_price, max(s.price_cents) AS max_price
      FROM seats s WHERE s.event_id = e.id
  ) all_seats
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS total
      FROM tickets t
     WHERE t.event_id = e.id AND ${LIVE_TICKET}
  ) live`;

/** Sort keys of the lists. Only these fixed texts are ever put into the SQL. */
const SORT_SQL = {
  startsAt: 'e.starts_at',
  createdAt: 'e.created_at',
  title: 'lower(e.title)',
  price: 'all_seats.min_price',
  availability: 'all_seats.total - live.total',
};

const futureStart = (startsAt, now) => {
  if (new Date(startsAt) > now) return;
  const issue = 'Choose a time in the future';
  throw new AppError('VALIDATION_ERROR', issue, [{ field: 'body.startsAt', issue }]);
};

/**
 * Events, their layouts and their seats (requirements FR-E*, FR-B*, FR-L*).
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize,
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   clock: { now(): Date },
 *   config: { maxCapacity: number, maxSeatsPerReservation: number },
 * }} deps
 */
export function createEventService({ sequelize, models, audit, clock, config }) {
  const { Event, Seat, User } = models;

  const select = (sql, bind, transaction) =>
    sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

  /** @returns {Promise<Array<{ id: string, total: number, available: number }>>} In layout order. */
  async function sectionAvailability(event) {
    const live = await select(
      `SELECT s.section_id AS id, count(*)::int AS total
         FROM tickets t
         JOIN seats s ON s.id = t.seat_id
        WHERE t.event_id = $eventId AND ${LIVE_TICKET}
        GROUP BY s.section_id`,
      { eventId: event.id, now: clock.now() },
    );
    const taken = new Map(live.map((row) => [row.id, row.total]));
    return event.layout.sections.map((section) => {
      const total = countSeats({ sections: [section] });
      return { id: section.id, total, available: total - (taken.get(section.id) ?? 0) };
    });
  }

  /** Everything the event page needs, except the state of single seats. */
  async function detail(event, actor) {
    const [organizer, sections] = await Promise.all([
      User.findByPk(event.organizerId, { attributes: ['firstName', 'lastName'] }),
      sectionAvailability(event),
    ]);
    const { id, title, description, venue, startsAt, layout, layoutVersion } = event;
    return {
      id,
      title,
      description,
      venue,
      startsAt,
      status: eventStatus(event, clock.now()),
      organizerName: `${organizer.firstName} ${organizer.lastName}`,
      layout,
      layoutVersion,
      sections,
      maxSeatsPerReservation: config.maxSeatsPerReservation,
      canManage: canManageEvent(actor, event),
    };
  }

  /** Finds an event the actor may see. Other people's drafts do not exist for them. */
  async function findVisible(actor, eventId) {
    const event = await Event.findByPk(eventId);
    if (!event || (event.status === 'DRAFT' && !canManageEvent(actor, event))) {
      throw new AppError('NOT_FOUND', 'Event not found');
    }
    return event;
  }

  /**
   * Runs a change on a locked event the actor manages. Holds lock the same row
   * `FOR SHARE`, so a change and a hold never overlap.
   *
   * @param {import('./audit.js').Context} ctx
   * @param {string} eventId
   * @param {{ action: string, details?: object }} attempt Recorded if the change is refused.
   * @param {(event: import('sequelize').Model, transaction: import('sequelize').Transaction) => Promise<void>} change
   */
  async function changeEvent(ctx, eventId, attempt, change) {
    const subject = { ...attempt, targetType: 'event', targetId: eventId, eventId };
    return audit.guard(ctx, subject, async (transaction) => {
      const event = await Event.findByPk(eventId, {
        transaction,
        lock: transaction.LOCK.NO_KEY_UPDATE,
      });
      if (!event || (event.status === 'DRAFT' && !canManageEvent(ctx.actor, event))) {
        throw new AppError('NOT_FOUND', 'Event not found');
      }
      if (!canManageEvent(ctx.actor, event)) {
        throw new AppError('FORBIDDEN', 'Only the organizer of this event can change it');
      }
      await change(event, transaction);
      return event;
    });
  }

  const record = (transaction, ctx, event, action, details) =>
    audit.record(transaction, ctx, {
      action,
      targetType: 'event',
      targetId: event.id,
      eventId: event.id,
      details,
    });

  const insertSeats = (event, seats, transaction) =>
    Seat.bulkCreate(seats.map((seat) => ({ ...seat, eventId: event.id })), { transaction });

  /**
   * A published layout may only gain seats (FR-E2, INV-7); names and row
   * offsets are drawing details and stay editable.
   * @returns {Promise<object[]>} The seats to add.
   */
  async function seatsToAdd(event, layout, transaction) {
    const { added, removed, repriced } = compareSeats(event.layout, layout);
    if (removed.length > 0) {
      const live = await select(
        `SELECT s.section_id AS "sectionId", s.row_label AS "rowLabel", s.seat_number AS "seatNumber"
           FROM tickets t
           JOIN seats s ON s.id = t.seat_id
          WHERE t.event_id = $eventId AND ${LIVE_TICKET}`,
        { eventId: event.id, now: clock.now() },
        transaction,
      );
      const inUse = new Set(live.map(seatKey));
      const blocked = removed.map(seatKey).filter((key) => inUse.has(key));
      if (blocked.length > 0) {
        throw new AppError(
          'SEAT_IN_USE',
          'Some of the removed seats are in checkout or sold',
          blocked.slice(0, 20).map((key) => ({ field: 'body.layout', issue: `Seat ${key} is in checkout or sold` })),
        );
      }
    }
    if (removed.length > 0 || repriced.length > 0) {
      const issue =
        removed.length > 0
          ? 'Seats cannot be removed after publishing'
          : 'Prices of existing seats cannot change after publishing';
      throw new AppError('VALIDATION_ERROR', issue, [{ field: 'body.layout', issue }]);
    }
    return added;
  }

  /** Runs one page of a list query. `conditions` are fixed SQL texts, values go in `bind`. */
  async function page({ conditions, bind, sort, order, page: number, pageSize }) {
    const where = conditions.join(' AND ');
    // Counting seats is the costly part; the total needs it only if a filter does.
    const countFrom = where.includes('all_seats') ? EVENTS_WITH_SEATS : 'events e';
    const [rows, [{ count }]] = await Promise.all([
      select(
        `SELECT e.id, e.title, e.venue, e.starts_at AS "startsAt", e.status, e.layout,
                all_seats.total AS "totalSeats", all_seats.total - live.total AS "availableSeats",
                all_seats.min_price AS "minPriceCents", all_seats.max_price AS "maxPriceCents"
           FROM ${EVENTS_WITH_SEATS} WHERE ${where}
          ORDER BY ${SORT_SQL[sort]} ${order === 'desc' ? 'DESC' : 'ASC'}, e.starts_at, e.id
          LIMIT $limit OFFSET $offset`,
        { ...bind, limit: pageSize, offset: (number - 1) * pageSize },
      ),
      select(`SELECT count(*)::int AS count FROM ${countFrom} WHERE ${where}`, bind),
    ]);
    return { rows, page: number, pageSize, total: count };
  }

  /** A draft has no seat rows yet, so its numbers come from the layout. */
  function listItem({ layout, ...row }) {
    const item = { ...row, status: eventStatus(row, clock.now()) };
    if (row.status !== 'DRAFT') return item;
    const total = countSeats(layout);
    const prices = layout.sections.map((section) => section.price);
    return {
      ...item,
      totalSeats: total,
      availableSeats: total,
      minPriceCents: Math.min(...prices),
      maxPriceCents: Math.max(...prices),
    };
  }

  return {
    /**
     * Published events that have not started yet (FR-B1).
     *
     * @param {{ q?: string, venue?: string, from?: string, to?: string, availableOnly?: boolean,
     *   sort: string, order: string, page: number, pageSize: number }} query `to` is exclusive.
     */
    async listPublished({ q, venue, from, to, availableOnly, ...paging }) {
      const conditions = [`e.status = 'PUBLISHED'`, 'e.starts_at > $now'];
      const bind = { now: clock.now() };
      const add = (condition, name, value) => {
        conditions.push(condition);
        bind[name] = value;
      };
      if (q) add('e.title ILIKE $q', 'q', `%${escapeLike(q)}%`);
      if (venue) add('e.venue ILIKE $venue', 'venue', `%${escapeLike(venue)}%`);
      if (from) add('e.starts_at >= $from', 'from', new Date(from));
      if (to) add('e.starts_at < $to', 'to', new Date(to));
      if (availableOnly) conditions.push('all_seats.total > live.total');

      const { rows, ...rest } = await page({ conditions, bind, ...paging });
      return { data: rows.map(listItem), ...rest };
    },

    /**
     * Events the actor manages: their own, or all of them for an admin.
     * @param {{ id: string, role: string }} actor
     * @param {{ q?: string, status?: string, sort: string, order: string, page: number, pageSize: number }} query
     */
    async listManaged(actor, { q, status, ...paging }) {
      const conditions = ['true'];
      const bind = { now: clock.now() };
      if (actor.role !== 'ADMIN') {
        conditions.push('e.organizer_id = $organizerId');
        bind.organizerId = actor.id;
      }
      if (q) {
        conditions.push('e.title ILIKE $q');
        bind.q = `%${escapeLike(q)}%`;
      }
      if (status) {
        conditions.push(`$status = CASE WHEN e.status = 'PUBLISHED' AND e.starts_at <= $now
                                        THEN 'CLOSED' ELSE e.status END`);
        bind.status = status;
      }
      const { rows, ...rest } = await page({ conditions, bind, ...paging });
      return { data: rows.map(listItem), ...rest };
    },

    /**
     * One event with its layout and free seats per section (FR-B2). Cancelled
     * and past events stay readable, for people who still have the link.
     * @throws {AppError} `NOT_FOUND`
     */
    async get(actor, eventId) {
      return detail(await findVisible(actor, eventId), actor);
    },

    /**
     * State of every numbered seat, without saying who holds it, plus free
     * places per section. Standing places are only counted.
     * @throws {AppError} `NOT_FOUND`
     */
    async seats(actor, eventId) {
      const event = await findVisible(actor, eventId);
      const [seats, sections] = await Promise.all([
        select(
          `SELECT s.id, s.section_id AS "sectionId", s.row_label AS "rowLabel", s.seat_number AS "seatNumber",
                  CASE live.status WHEN 'VALID' THEN 'TAKEN' WHEN 'HELD' THEN 'HELD' ELSE 'FREE' END AS state
             FROM seats s
             LEFT JOIN (
               SELECT t.seat_id, t.status
                 FROM tickets t
                WHERE t.event_id = $eventId AND ${LIVE_TICKET}
             ) live ON live.seat_id = s.id
            WHERE s.event_id = $eventId AND s.row_label <> ''
            ORDER BY s.section_id, s.row_label, s.seat_number`,
          { eventId, now: clock.now() },
        ),
        sectionAvailability(event),
      ]);
      return { seats, sections };
    },

    /**
     * Creates a draft owned by the actor (FR-E1).
     * @throws {AppError} `VALIDATION_ERROR` if it starts in the past
     */
    async create(ctx, input) {
      const now = clock.now();
      futureStart(input.startsAt, now);
      const event = await sequelize.transaction(async (transaction) => {
        const created = await Event.create(
          { ...input, organizerId: ctx.actor.id, createdAt: now, updatedAt: now },
          { transaction },
        );
        await record(transaction, ctx, created, 'EVENT_CREATED', {
          title: created.title,
          venue: created.venue,
          startsAt: created.startsAt,
          seats: countSeats(created.layout),
        });
        return created;
      });
      return detail(event, ctx.actor);
    },

    /**
     * Edits a draft freely, or a published event within FR-E2. Values that are
     * already in place are not a change and write no audit entry.
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`, `INVALID_TRANSITION`, `SEAT_IN_USE`, `VALIDATION_ERROR`
     */
    async update(ctx, eventId, changes) {
      const attempt = { action: 'EVENT_UPDATED', details: { requested: Object.keys(changes) } };
      const event = await changeEvent(ctx, eventId, attempt, async (event, transaction) => {
        const now = clock.now();
        assertEventAction('edit', event, now);

        const next = {};
        const before = {};
        const after = {};
        for (const field of ['title', 'description', 'venue', 'startsAt']) {
          if (changes[field] === undefined) continue;
          const value = field === 'startsAt' ? new Date(changes.startsAt) : changes[field];
          if (value.valueOf() === event[field].valueOf()) continue;
          before[field] = event[field];
          after[field] = value;
          next[field] = value;
        }
        if (next.startsAt) futureStart(next.startsAt, now);

        if (changes.layout && !sameLayout(event.layout, changes.layout)) {
          if (event.status === 'PUBLISHED') {
            await insertSeats(event, await seatsToAdd(event, changes.layout, transaction), transaction);
          }
          before.seats = countSeats(event.layout);
          after.seats = countSeats(changes.layout);
          next.layout = changes.layout;
          next.layoutVersion = event.layoutVersion + 1;
          after.layoutVersion = next.layoutVersion;
        }

        if (Object.keys(next).length === 0) return;
        await event.update({ ...next, updatedAt: now }, { transaction });
        await record(transaction, ctx, event, 'EVENT_UPDATED', { before, after });
      });
      return detail(event, ctx.actor);
    },

    /**
     * DRAFT → PUBLISHED, creating one seat row per place in the layout (FR-E3).
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`, `INVALID_TRANSITION`, `VALIDATION_ERROR`
     */
    async publish(ctx, eventId) {
      const event = await changeEvent(ctx, eventId, { action: 'EVENT_PUBLISHED' }, async (event, transaction) => {
        const now = clock.now();
        const status = assertEventAction('publish', event, now);
        futureStart(event.startsAt, now);
        // The capacity limit may have been lowered since the draft was saved.
        const layout = createLayoutSchema(config).safeParse(event.layout);
        if (!layout.success) {
          throw new AppError(
            'VALIDATION_ERROR',
            'The seat layout is no longer valid',
            layout.error.issues.map((issue) => ({
              field: ['body', 'layout', ...issue.path].join('.'),
              issue: issue.message,
            })),
          );
        }
        const seats = materialize(event.layout);
        await insertSeats(event, seats, transaction);
        await event.update({ status, publishedAt: now, updatedAt: now }, { transaction });
        await record(transaction, ctx, event, 'EVENT_PUBLISHED', { seats: seats.length });
      });
      return detail(event, ctx.actor);
    },

    /**
     * PUBLISHED → CANCELLED together with every live reservation, and through
     * them their tickets, in one transaction (FR-E4, W3.4).
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`, `INVALID_TRANSITION`
     */
    async cancel(ctx, eventId) {
      const event = await changeEvent(ctx, eventId, { action: 'EVENT_CANCELLED' }, async (event, transaction) => {
        const now = clock.now();
        const status = assertEventAction('cancel', event, now);
        await event.update({ status, updatedAt: now }, { transaction });

        // Locked in id order, like every statement that takes several reservations.
        const reservations = await select(
          `SELECT id, status FROM reservations
            WHERE event_id = $eventId AND status IN ('HELD', 'CONFIRMED')
            ORDER BY id FOR UPDATE`,
          { eventId },
          transaction,
        );
        const tickets = await select(
          `SELECT t.id, t.reservation_id AS "reservationId", s.section_id AS "sectionId",
                  s.row_label AS "rowLabel", s.seat_number AS "seatNumber"
             FROM tickets t JOIN seats s ON s.id = t.seat_id
            WHERE t.event_id = $eventId AND t.status = 'VALID' ORDER BY t.id`,
          { eventId },
          transaction,
        );
        await sequelize.query(
          `UPDATE reservations
              SET status = 'CANCELLED', cancelled_at = $now, cancelled_by = $actorId, updated_at = $now
            WHERE event_id = $eventId AND status IN ('HELD', 'CONFIRMED')`,
          { bind: { eventId, now, actorId: ctx.actor.id }, transaction },
        );

        await record(transaction, ctx, event, 'EVENT_CANCELLED', {
          reservations: reservations.length,
          tickets: tickets.length,
        });
        await audit.recordAll(transaction, ctx, [
          ...reservations.map((reservation) => ({
            action: 'RESERVATION_CANCELLED',
            targetType: 'reservation',
            targetId: reservation.id,
            reservationId: reservation.id,
            eventId,
            details: { before: reservation.status, after: 'CANCELLED', because: 'EVENT_CANCELLED' },
          })),
          ...tickets.map((ticket) => ({
            action: 'TICKET_CANCELLED',
            targetType: 'ticket',
            targetId: ticket.id,
            reservationId: ticket.reservationId,
            eventId,
            details: { before: 'VALID', after: 'CANCELLED', because: 'EVENT_CANCELLED', seat: seatKey(ticket) },
          })),
        ]);
      });
      return detail(event, ctx.actor);
    },

    /**
     * Deletes a draft. A draft has no seats, so nobody can have reserved any.
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`, `INVALID_TRANSITION`
     */
    async remove(ctx, eventId) {
      await changeEvent(ctx, eventId, { action: 'EVENT_DELETED' }, async (event, transaction) => {
        assertEventAction('delete', event, clock.now());
        await event.destroy({ transaction });
        await record(transaction, ctx, event, 'EVENT_DELETED', { title: event.title });
      });
    },
  };
}

/** Compares by content: jsonb does not keep the order of keys. */
function sameLayout(a, b) {
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  };
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
}
