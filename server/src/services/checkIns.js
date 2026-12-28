import { QueryTypes } from 'sequelize';
import { AppError } from '../domain/errors.js';
import { seatKey } from '../domain/layout.js';
import { findManagedEvent } from './managedEvent.js';

const CODE = /^[0-9a-f]{32}$/;

/**
 * Checking tickets at the entrance (FR-C1).
 *
 * @param {{
 *   sequelize: import('sequelize').Sequelize,
 *   models: ReturnType<import('../db/models/index.js').initModels>,
 *   audit: ReturnType<import('./audit.js').createAuditService>,
 *   clock: { now(): Date },
 * }} deps
 */
export function createCheckInService({ sequelize, models, audit, clock }) {
  const select = (sql, bind, transaction) =>
    sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

  /** What a code belongs to. None of this ever changes, so it needs no lock. */
  async function findTicket(eventId, code) {
    if (!CODE.test(code)) return undefined; // somebody showed another QR code
    const [ticket] = await select(
      `SELECT t.id, t.reservation_id AS "reservationId", s.section_id AS "sectionId",
              s.row_label AS "rowLabel", s.seat_number AS "seatNumber",
              concat_ws(' ', u.first_name, u.last_name) AS holder
         FROM tickets t JOIN seats s ON s.id = t.seat_id JOIN users u ON u.id = t.owner_id
        WHERE t.code = $code AND t.event_id = $eventId`,
      { code, eventId },
    );
    return ticket;
  }

  return {
    /**
     * Lets one ticket in, once. The reservation is locked first, as a
     * cancellation does, so a ticket is never both used and paid back; of two
     * scanners with the same ticket one wins (INV-8).
     *
     * @param {import('./audit.js').Context} ctx
     * @param {string} eventId
     * @param {string} code
     * @returns {Promise<{ holder: string, sectionName: string, rowLabel: string, seatNumber: number, checkedInAt: Date }>}
     * @throws {AppError} `NOT_FOUND`, `FORBIDDEN`, `TICKET_UNKNOWN`; `TICKET_USED` and
     *   `TICKET_CANCELLED` with the ticket in `details`
     */
    async checkIn(ctx, eventId, code) {
      const ticket = await findTicket(eventId, code);
      const action = 'TICKET_CHECKED_IN';
      // The code itself is never logged: whoever has it has the ticket (AUD-7).
      const subject = ticket
        ? {
            action,
            targetType: 'ticket',
            targetId: ticket.id,
            reservationId: ticket.reservationId,
            eventId,
            details: { seat: seatKey(ticket) },
          }
        : { action, targetType: 'event', targetId: eventId, eventId };

      return audit.guard(ctx, subject, async (transaction) => {
        const refusal = 'Only the organizer of this event can check its tickets';
        const event = await findManagedEvent(models, ctx.actor, eventId, { refusal, transaction });
        const unknown = () => new AppError('TICKET_UNKNOWN', 'This is not a ticket for this event');
        if (!ticket) throw unknown();

        const { reservationId, sectionId, id, ...shown } = ticket;
        await select('SELECT id FROM reservations WHERE id = $reservationId FOR UPDATE', { reservationId }, transaction);
        const now = clock.now();
        const [used] = await select(
          `UPDATE tickets SET checked_in_at = $now, checked_in_by = $actorId
            WHERE id = $id AND status = 'VALID' AND checked_in_at IS NULL RETURNING id`,
          { id, now, actorId: ctx.actor.id },
          transaction,
        );
        const sectionName = event.layout.sections.find((section) => section.id === sectionId)?.name ?? sectionId;
        const view = { ...shown, sectionName, checkedInAt: now };
        if (used) {
          await audit.record(transaction, ctx, subject);
          return view;
        }

        const [current] = await select(
          'SELECT status, checked_in_at AS "checkedInAt" FROM tickets WHERE id = $id',
          { id },
          transaction,
        );
        const details = [{ issue: current.status, ...view, checkedInAt: current.checkedInAt }];
        if (current.status === 'CANCELLED') throw new AppError('TICKET_CANCELLED', 'This ticket was cancelled', details);
        if (current.status === 'VALID') throw new AppError('TICKET_USED', 'This ticket was already used', details);
        throw unknown(); // Not issued yet, or never: nobody can know its code.
      });
    },
  };
}
