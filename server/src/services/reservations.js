import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { AppError } from '../domain/errors.js';
import { assertEventAction, eventStatus } from '../domain/events.js';
import { seatKey } from '../domain/layout.js';
import {
  assertReservationAction,
  cancellableUntil,
  relationsTo,
  reservationStatus,
} from '../domain/reservations.js';
import { createSeatAllocator, seatsUnavailable } from './allocateSeats.js';
import { STATUS_NOW } from './liveSql.js';
import { retryDeadlocks } from './retryDeadlocks.js';
import { createPaymentSettler } from './settlePayments.js';

const SYSTEM = { actor: null };
const SWEEP_BATCH = 100;

const SORT_SQL = { createdAt: 'r.created_at', startsAt: 'e.starts_at' };

const PAYMENT_PROBLEMS = {
  DECLINED: 'The payment was declined.',
  NEEDS_BANK: 'This card needs a confirmation by the bank, which we do not support. Please use another card.',
  AMOUNT_TOO_SMALL: 'This amount is too small to be paid by card.',
};

const notFound = () => new AppError('NOT_FOUND', 'Reservation not found');

/**
 * Holds, confirmation, cancellation and expiry (requirements FR-R*, package CON).
 *
 * Every transaction locks in the same order, which is what prevents deadlocks:
 * user, event, reservations by id, seats by id (ADR 0001). Tickets are never
 * updated here: their status follows the reservation (INV-4).
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize,
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   clock: { now(): Date },
 *   config: { holdTtlSeconds: number, maxActiveHolds: number, cancelCutoffHours: number },
 *   payments: import('../payments/index.js').PaymentProvider,
 * }} deps
 */
export function createReservationService({ sequelize, models, audit, clock, config, payments }) {
  const { Event } = models;

  const select = (sql, bind, transaction) =>
    sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });
  const allocateSeats = createSeatAllocator({ sequelize, select });
  const settlePayments = createPaymentSettler({ sequelize, select, audit, clock, payments });

  const aboutReservation = ({ id, eventId }, action, details) => ({
    action,
    targetType: 'reservation',
    targetId: id,
    reservationId: id,
    eventId,
    details,
  });
  const aboutPayment = ({ id: reservationId, eventId }, payment, action, more) => ({
    action,
    targetType: 'payment',
    targetId: payment.id,
    reservationId,
    eventId,
    details: { amountCents: payment.amountCents, provider: payments.name },
    ...more,
  });
  const aboutTickets = ({ id: reservationId, eventId }, tickets, action, details) =>
    tickets.map((ticket) => ({
      action,
      targetType: 'ticket',
      targetId: ticket.id,
      reservationId,
      eventId,
      details: { ...details, seat: seatKey(ticket) },
    }));

  const ticketsOf = (reservationId, transaction) =>
    select(
      `SELECT t.id, s.section_id AS "sectionId", s.row_label AS "rowLabel", s.seat_number AS "seatNumber"
         FROM tickets t JOIN seats s ON s.id = t.seat_id WHERE t.reservation_id = $reservationId ORDER BY t.id`,
      { reservationId },
      transaction,
    );

  /**
   * Stores HELD → EXPIRED for holds past their time, which frees their seats.
   *
   * @param {{ reservationId?: string, eventId?: string }} scope Neither means a batch of the
   *   sweeper, which leaves alone what others are working on.
   * @returns {Promise<number>} How many.
   */
  async function expireHolds({ reservationId, eventId }, transaction, ctx = SYSTEM) {
    const now = clock.now();
    const scope = reservationId ? 'AND id = $reservationId' : eventId ? 'AND event_id = $eventId' : '';
    const due = await select(
      `SELECT id, event_id AS "eventId", expires_at AS "expiresAt" FROM reservations
        WHERE status = 'HELD' AND expires_at <= $now ${scope}
        ORDER BY id ${scope ? 'FOR UPDATE' : `LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED`}`,
      { now, ...(reservationId && { reservationId }), ...(!reservationId && eventId && { eventId }) },
      transaction,
    );
    if (due.length === 0) return 0;
    await select(
      `UPDATE reservations SET status = 'EXPIRED', updated_at = $now WHERE id = ANY($ids::uuid[]) RETURNING id`,
      { now, ids: due.map(({ id }) => id) },
      transaction,
    );
    await audit.recordAll(
      transaction,
      { ...ctx, actor: null },
      due.map((hold) =>
        aboutReservation(hold, 'HOLD_EXPIRED', { before: 'HELD', after: 'EXPIRED', expiresAt: hold.expiresAt }),
      ),
    );
    return due.length;
  }

  /** Runs `work`; if it finds the hold run out, stores that too, since its own transaction is undone. */
  async function storingExpiry(ctx, reservationId, work) {
    try {
      return await work();
    } catch (error) {
      if (error.code === 'HOLD_EXPIRED') {
        await sequelize.transaction((transaction) => expireHolds({ reservationId }, transaction, ctx));
      }
      throw error;
    }
  }

  /** Locks a reservation and decides if the actor may do this with it now. */
  async function lockFor(action, ctx, id, transaction) {
    const [found] = await select('SELECT event_id AS "eventId" FROM reservations WHERE id = $id', { id }, transaction);
    if (!found) throw notFound();
    const event = await Event.findByPk(found.eventId, { transaction, lock: transaction.LOCK.SHARE });
    const [reservation] = await select(
      `SELECT id, user_id AS "userId", event_id AS "eventId", status, expires_at AS "expiresAt",
              total_cents AS "totalCents"
         FROM reservations WHERE id = $id FOR UPDATE`,
      { id },
      transaction,
    );
    const relations = relationsTo(ctx.actor, reservation, event);
    if (relations.length === 0) throw notFound(); // FR-T2: not even that it exists
    const now = clock.now();
    const cutoffHours = config.cancelCutoffHours;
    const to = assertReservationAction(action, reservation, { relations, event, now, cutoffHours });
    return { reservation, relations, to, now };
  }

  /** Whoever got in keeps the ticket. Read after the lock, which a check-in needs too (INV-8). */
  async function assertUnused(reservationId, transaction) {
    const used = await select(
      'SELECT id FROM tickets WHERE reservation_id = $reservationId AND checked_in_at IS NOT NULL LIMIT 1',
      { reservationId },
      transaction,
    );
    if (used.length > 0) {
      throw new AppError('INVALID_TRANSITION', 'A ticket was already used at the entrance, so this cannot be cancelled');
    }
  }

  /** The payment to make: the unanswered one of an earlier request, or a new one. */
  async function openPayment(ctx, reservation, transaction) {
    const [pending] = await select(
      `SELECT id, amount_cents AS "amountCents" FROM payments
        WHERE reservation_id = $id AND status = 'PENDING'`,
      { id: reservation.id },
      transaction,
    );
    if (pending) return pending;
    const payment = { id: randomUUID(), amountCents: reservation.totalCents };
    const now = clock.now();
    // The id doubles as the idempotency key towards the provider.
    await sequelize.query(
      `INSERT INTO payments (id, reservation_id, provider, idempotency_key, amount_cents, created_at, updated_at)
       VALUES ($id, $reservationId, $provider, $key, $amountCents, $now, $now)`,
      {
        bind: { ...payment, key: payment.id, reservationId: reservation.id, provider: payments.name, now },
        transaction,
      },
    );
    await audit.record(transaction, ctx, aboutPayment(reservation, payment, 'PAYMENT_REQUESTED'));
    return payment;
  }

  /**
   * Asks the provider for the money. No transaction is open meanwhile, so a
   * slow provider blocks nobody.
   * @throws {AppError} `PAYMENT_FAILED` if declined, `SERVICE_UNAVAILABLE` without an answer
   */
  async function takePayment(ctx, reservation, payment, cardToken) {
    let answer;
    try {
      answer = await payments.createPayment({
        amountCents: payment.amountCents,
        reservationId: reservation.id,
        idempotencyKey: payment.id,
        cardToken,
      });
    } catch {
      // It may or may not have gone through. The payment stays PENDING, so the
      // next attempt asks with the same key.
      const failure = { outcome: 'FAILED', reason: 'NO_ANSWER' };
      await sequelize.transaction((transaction) =>
        audit.record(transaction, ctx, aboutPayment(reservation, payment, 'PAYMENT_REQUESTED', failure)),
      );
      throw new AppError(
        'SERVICE_UNAVAILABLE',
        'The payment service did not answer. Please try again; you will not pay twice.',
      );
    }
    if (answer.status === 'SUCCEEDED') return answer;
    const { reason = 'DECLINED' } = answer;

    await sequelize.transaction(async (transaction) => {
      const changed = await select(
        `UPDATE payments SET status = 'FAILED', provider_ref = $ref, updated_at = $now
          WHERE id = $id AND status = 'PENDING' RETURNING id`,
        { id: payment.id, ref: answer.providerRef, now: clock.now() },
        transaction,
      );
      if (changed.length === 0) return;
      const failure = { outcome: 'FAILED', reason };
      await audit.record(transaction, ctx, aboutPayment(reservation, payment, 'PAYMENT_FAILED', failure));
    });
    throw new AppError(
      'PAYMENT_FAILED',
      `${PAYMENT_PROBLEMS[reason]} Your seats are still yours until the time runs out.`,
    );
  }

  /**
   * HELD → CONFIRMED, decided by one guarded update: it and an expiry or a
   * cancellation of the same row can never both succeed (INV-3).
   *
   * @returns {Promise<string>} The status afterwards. Not CONFIRMED means the hold was
   *   lost while paying; the payment is then stored as taken, to be refunded.
   */
  function completeConfirmation(ctx, reservation, payment, charge) {
    return sequelize.transaction(async (transaction) => {
      const now = clock.now();
      const won = await select(
        `UPDATE reservations SET status = 'CONFIRMED', confirmed_at = $now, updated_at = $now
          WHERE id = $id AND status = 'HELD' AND expires_at > $now RETURNING id`,
        { id: reservation.id, now },
        transaction,
      );
      if (won.length === 0) {
        const [current] = await select(
          'SELECT status, expires_at AS "expiresAt" FROM reservations WHERE id = $id FOR UPDATE',
          { id: reservation.id },
          transaction,
        );
        // Another request with the same payment got here first.
        if (current.status === 'CONFIRMED') return 'CONFIRMED';
        await storeCharge();
        return reservationStatus(current, now);
      }
      await storeCharge();
      await audit.record(
        transaction,
        ctx,
        aboutReservation(reservation, 'RESERVATION_CONFIRMED', { before: 'HELD', after: 'CONFIRMED' }),
      );
      const tickets = await ticketsOf(reservation.id, transaction);
      const change = { before: 'HELD', after: 'VALID' };
      await audit.recordAll(transaction, ctx, aboutTickets(reservation, tickets, 'TICKET_ISSUED', change));
      return 'CONFIRMED';

      async function storeCharge() {
        if (!payment) return;
        const changed = await select(
          `UPDATE payments SET status = 'SUCCEEDED', provider_ref = $ref, updated_at = $now
            WHERE id = $id AND status IN ('PENDING', 'FAILED') RETURNING id`,
          { id: payment.id, ref: charge.providerRef, now },
          transaction,
        );
        if (changed.length === 0) return;
        await audit.record(transaction, ctx, aboutPayment(reservation, payment, 'PAYMENT_SUCCEEDED'));
      }
    });
  }

  /** What the owner sees. Ticket codes appear only while the tickets are valid (FR-T1). */
  async function detail(id) {
    const now = clock.now();
    const [[row], seats, [payment]] = await Promise.all([
      select(
        `SELECT r.id, r.user_id AS "userId", r.status, r.expires_at AS "expiresAt", r.total_cents AS "totalCents",
                r.created_at AS "createdAt", r.confirmed_at AS "confirmedAt", r.cancelled_at AS "cancelledAt",
                e.id AS "eventId", e.title, e.venue, e.starts_at AS "startsAt", e.status AS "eventStatus", e.layout
           FROM reservations r JOIN events e ON e.id = r.event_id WHERE r.id = $id`,
        { id },
      ),
      select(
        `SELECT t.id AS "ticketId", s.section_id AS "sectionId", s.row_label AS "rowLabel",
                s.seat_number AS "seatNumber", t.price_cents AS "priceCents", t.status, t.code,
                t.checked_in_at AS "checkedInAt"
           FROM tickets t JOIN seats s ON s.id = t.seat_id
          WHERE t.reservation_id = $id
          ORDER BY s.section_id, length(s.row_label), s.row_label, s.seat_number`,
        { id },
      ),
      select(
        `SELECT status FROM payments WHERE reservation_id = $id AND status <> 'FAILED'
          ORDER BY created_at DESC LIMIT 1`,
        { id },
      ),
    ]);
    if (!row) throw notFound();

    const { userId, eventId, title, venue, startsAt, eventStatus: storedStatus, layout, ...reservation } = row;
    const status = reservationStatus(row, now);
    const until = cancellableUntil(row, config.cancelCutoffHours);
    const names = new Map(layout.sections.map((section) => [section.id, section.name]));
    const used = seats.some(({ checkedInAt }) => checkedInAt);
    const ended = status === 'EXPIRED' || status === 'CANCELLED';
    return {
      userId,
      view: {
        ...reservation,
        status,
        // Counted here, so the countdown does not depend on the clock of the device.
        secondsLeft: status === 'HELD' ? Math.ceil((row.expiresAt - now) / 1000) : null,
        cancellableUntil: status === 'CONFIRMED' ? until : null,
        canCancel: status === 'HELD' || (status === 'CONFIRMED' && now < until && !used),
        refund: ended && payment ? (payment.status === 'REFUNDED' ? 'DONE' : 'PENDING') : null,
        event: { id: eventId, title, venue, startsAt, status: eventStatus({ status: storedStatus, startsAt }, now) },
        seats: seats.map(({ sectionId, code, status: ticketStatus, ...seat }) => ({
          ...seat,
          sectionName: names.get(sectionId) ?? sectionId,
          code: ticketStatus === 'VALID' ? code : null,
        })),
      },
    };
  }
  const view = async (id) => (await detail(id)).view;

  return {
    /** What the checkout page needs to ask for a card, or `null` if payments are simulated. */
    cardForm: payments.cardForm ?? null,

    /**
     * Holds seats for a few minutes, all of them or none (FR-R1, FR-R2).
     *
     * @param {import('./audit.js').Context} ctx
     * @param {string} eventId
     * @param {{ seatIds: string[], places: Array<{ sectionId: string, quantity: number }> }} request
     * @param {string} [idempotencyKey] Repeating a request with the same key returns the same hold.
     * @returns {Promise<{ reservation: object, created: boolean }>}
     * @throws {AppError} `NOT_FOUND`, `INVALID_TRANSITION`, `HOLD_LIMIT_REACHED`,
     *   `SEAT_UNAVAILABLE`, `INSUFFICIENT_CAPACITY`, `VALIDATION_ERROR`
     */
    async hold(ctx, eventId, request, idempotencyKey = null) {
      const attempt = {
        action: 'HOLD_CREATED',
        targetType: 'event',
        targetId: eventId,
        eventId,
        details: { requested: request },
      };
      const userId = ctx.actor.id;
      const work = async (transaction) => {
        // One hold at a time per user: this makes the limit and the key below reliable.
        await select('SELECT id FROM users WHERE id = $userId FOR NO KEY UPDATE', { userId }, transaction);
        if (idempotencyKey) {
          const [earlier] = await select(
            `SELECT id, event_id AS "eventId" FROM reservations
              WHERE user_id = $userId AND idempotency_key = $idempotencyKey`,
            { userId, idempotencyKey },
            transaction,
          );
          if (earlier && earlier.eventId !== eventId) {
            const issue = 'This key was already used for another event';
            throw new AppError('VALIDATION_ERROR', issue, [{ field: 'headers.idempotency-key', issue }]);
          }
          if (earlier) return { id: earlier.id, created: false };
        }

        // Shared with other holds, but not with an edit or cancellation of the event.
        const event = await Event.findByPk(eventId, { transaction, lock: transaction.LOCK.SHARE });
        if (!event || event.status === 'DRAFT') throw new AppError('NOT_FOUND', 'Event not found');
        const now = clock.now();
        assertEventAction('reserve', event, now);

        const [{ active }] = await select(
          `SELECT count(*)::int AS active FROM reservations
            WHERE user_id = $userId AND status = 'HELD' AND expires_at > $now`,
          { userId, now },
          transaction,
        );
        if (active >= config.maxActiveHolds) {
          throw new AppError(
            'HOLD_LIMIT_REACHED',
            `You already have ${active} checkouts open. Finish or cancel one first.`,
          );
        }

        await expireHolds({ eventId }, transaction, ctx);
        const seats = await allocateSeats(event, request, transaction);

        const reservation = {
          id: randomUUID(),
          eventId,
          totalCents: seats.reduce((sum, seat) => sum + seat.priceCents, 0),
          expiresAt: new Date(now.getTime() + config.holdTtlSeconds * 1000),
        };
        await sequelize.query(
          `INSERT INTO reservations (id, user_id, event_id, expires_at, total_cents, idempotency_key, created_at, updated_at)
           VALUES ($id, $userId, $eventId, $expiresAt, $totalCents, $idempotencyKey, $now, $now)`,
          { bind: { ...reservation, userId, idempotencyKey, now }, transaction },
        );
        await sequelize.query(
          `INSERT INTO tickets (reservation_id, seat_id, event_id, owner_id, price_cents, created_at)
           SELECT $id, s.id, s.event_id, $userId, s.price_cents, $now
             FROM seats s WHERE s.id = ANY($seatIds::uuid[])`,
          { bind: { id: reservation.id, userId, now, seatIds: seats.map(({ id }) => id) }, transaction },
        );
        await audit.record(
          transaction,
          ctx,
          aboutReservation(reservation, 'HOLD_CREATED', {
            after: 'HELD',
            seats: seats.map(seatKey),
            totalCents: reservation.totalCents,
            expiresAt: reservation.expiresAt,
          }),
        );
        return { id: reservation.id, created: true };
      };

      const { id, created } = await retryDeadlocks(() =>
        audit.guard(ctx, attempt, async (transaction) => {
          try {
            return await work(transaction);
          } catch (error) {
            // The last line of defence (INV-1): only a bug in the locking gets this far.
            if (error?.original?.constraint === 'tickets_one_live_per_seat') throw seatsUnavailable();
            throw error;
          }
        }),
      );
      return { reservation: await view(id), created };
    },

    /**
     * Pays for a hold and turns it into tickets (FR-R3). Repeating the request
     * returns the same tickets and takes no second payment (FR-R6).
     *
     * @param {import('./audit.js').Context} ctx
     * @param {string} id
     * @param {{ cardToken?: string }} [card] Needed if the payment provider has a `cardForm`.
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`, `HOLD_EXPIRED`, `INVALID_TRANSITION`,
     *   `VALIDATION_ERROR`, `PAYMENT_FAILED`, `SERVICE_UNAVAILABLE`
     */
    async confirm(ctx, id, { cardToken } = {}) {
      const attempt = aboutReservation({ id }, 'RESERVATION_CONFIRMED');
      return storingExpiry(ctx, id, async () => {
        const { reservation, payment, done } = await retryDeadlocks(() =>
          audit.guard(ctx, attempt, async (transaction) => {
            const { reservation, to } = await lockFor('confirm', ctx, id, transaction);
            if (to === null) return { done: true };
            const free = reservation.totalCents === 0;
            if (!free && payments.cardForm && !cardToken) {
              throw new AppError('VALIDATION_ERROR', 'The card details are missing');
            }
            return { reservation, payment: free ? null : await openPayment(ctx, reservation, transaction) };
          }),
        );
        if (done) return view(id);

        const charge = payment && (await takePayment(ctx, reservation, payment, cardToken));
        const status = await completeConfirmation(ctx, reservation, payment, charge);
        if (status === 'CONFIRMED') return view(id);

        if (status === 'EXPIRED') {
          await sequelize.transaction((transaction) => expireHolds({ reservationId: id }, transaction, ctx));
        }
        await settlePayments(ctx, { reservationId: id });
        const refusal =
          status === 'EXPIRED'
            ? new AppError('HOLD_EXPIRED', 'Your time ran out while paying. You get the money back.')
            : new AppError('INVALID_TRANSITION', 'The reservation was cancelled while paying. You get the money back.');
        await audit.recordRefusal(ctx, { ...attempt, eventId: reservation.eventId }, refusal);
        throw refusal;
      });
    },

    /**
     * Gives the seats back (FR-R5). The owner may cancel a hold at any time and
     * tickets until the cutoff; the event's organizer and admins until it starts.
     * Once one of the tickets was used, nobody can.
     *
     * @throws {AppError} `NOT_FOUND`, `HOLD_EXPIRED`, `INVALID_TRANSITION`, `CANCELLATION_CLOSED`
     */
    async cancel(ctx, id) {
      const attempt = aboutReservation({ id }, 'RESERVATION_CANCELLED');
      return storingExpiry(ctx, id, async () => {
        await retryDeadlocks(() =>
          audit.guard(ctx, attempt, async (transaction) => {
            const { reservation, relations, to, now } = await lockFor('cancel', ctx, id, transaction);
            if (to === null) return;
            if (reservation.status === 'CONFIRMED') await assertUnused(id, transaction);
            await select(
              `UPDATE reservations
                  SET status = 'CANCELLED', cancelled_at = $now, cancelled_by = $actorId, updated_at = $now
                WHERE id = $id RETURNING id`,
              { id, now, actorId: ctx.actor.id },
              transaction,
            );
            const details = { before: reservation.status, after: to, by: relations[0] };
            await audit.record(transaction, ctx, aboutReservation(reservation, 'RESERVATION_CANCELLED', details));
            if (reservation.status === 'CONFIRMED') {
              const tickets = await ticketsOf(id, transaction);
              const change = { before: 'VALID', after: 'CANCELLED' };
              await audit.recordAll(transaction, ctx, aboutTickets(reservation, tickets, 'TICKET_CANCELLED', change));
            }
          }),
        );
        await settlePayments(ctx, { reservationId: id });
        return view(id);
      });
    },

    /**
     * The actor's own reservations.
     * @param {{ id: string }} actor
     * @param {{ status?: string, sort: string, order: string, page: number, pageSize: number }} query
     */
    async list(actor, { status, sort, order, page, pageSize }) {
      const now = clock.now();
      const bind = { userId: actor.id, now, ...(status && { status }) };
      const from = `FROM reservations r JOIN events e ON e.id = r.event_id
                    WHERE r.user_id = $userId ${status ? `AND ${STATUS_NOW} = $status` : ''}`;
      const [rows, [{ count }]] = await Promise.all([
        select(
          `SELECT r.id, ${STATUS_NOW} AS status, r.expires_at AS "expiresAt", r.total_cents AS "totalCents",
                  r.created_at AS "createdAt", e.id AS "eventId", e.title, e.venue, e.starts_at AS "startsAt",
                  (SELECT count(*)::int FROM tickets t WHERE t.reservation_id = r.id) AS "seatCount"
             ${from}
            ORDER BY ${SORT_SQL[sort]} ${order === 'desc' ? 'DESC' : 'ASC'}, r.id
            LIMIT $limit OFFSET $offset`,
          { ...bind, limit: pageSize, offset: (page - 1) * pageSize },
        ),
        select(`SELECT count(*)::int AS count ${from}`, bind),
      ]);
      const data = rows.map(({ eventId, title, venue, startsAt, ...row }) => ({
        ...row,
        event: { id: eventId, title, venue, startsAt },
      }));
      return { data, page, pageSize, total: count };
    },

    /** @throws {AppError} `NOT_FOUND`, also for other people's reservations (FR-T2) */
    async get(actor, id) {
      const { userId, view: reservation } = await detail(id);
      if (userId !== actor.id) throw notFound();
      return reservation;
    },

    /**
     * A reservation whose tickets can be handed out (FR-T3).
     * @throws {AppError} `NOT_FOUND`, `INVALID_TRANSITION` if its tickets are not valid
     */
    async getConfirmed(actor, id) {
      const reservation = await this.get(actor, id);
      if (reservation.status !== 'CONFIRMED') {
        throw new AppError('INVALID_TRANSITION', 'Only the tickets of a confirmed reservation can be downloaded');
      }
      return reservation;
    },

    /**
     * Tidies up: stores overdue expiries and refunds what is still owed. Safe to
     * run in several processes at once.
     * @returns {Promise<{ expired: number, refunded: number, failed: number }>}
     */
    async sweep() {
      let expired = 0;
      let batch;
      do {
        batch = await sequelize.transaction((transaction) => expireHolds({}, transaction));
        expired += batch;
      } while (batch === SWEEP_BATCH);
      return { expired, ...(await settlePayments(SYSTEM)) };
    },
  };
}
