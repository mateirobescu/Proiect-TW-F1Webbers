import { RESERVATION_STATUSES, ROLES, confirmSchema, createHoldSchema, pageQueryFields } from '@f1/shared';
import { Router } from 'express';
import { z } from 'zod';
import { ticketsFileName, ticketsPdf } from '../../tickets/pdf.js';
import { createHoldLimiter } from '../middleware/rateLimit.js';
import { requireRole } from '../middleware/session.js';
import { validate } from '../middleware/validate.js';

const params = z.object({ id: z.uuid() });
const headers = z.object({
  'idempotency-key': z
    .string()
    .regex(/^[\x21-\x7e]{1,100}$/, 'Use 1 to 100 visible characters')
    .optional(),
});
const listQuery = z.strictObject({
  status: z.enum(RESERVATION_STATUSES).optional(),
  ...pageQueryFields({ sortFields: ['createdAt', 'startsAt'], defaultSort: 'createdAt', defaultOrder: 'desc' }),
});
const isTimeZone = (timeZone) => {
  try {
    return Boolean(new Intl.DateTimeFormat('en-GB', { timeZone }));
  } catch {
    return false;
  }
};
const pdfQuery = z.strictObject({
  timeZone: z.string().max(60).refine(isTimeZone, 'Unknown time zone').default('Europe/Bucharest'),
});
const context = (req) => ({ actor: req.user, requestId: req.id });

/**
 * Holding, confirming and cancelling seats (architecture.md §5). Every
 * signed-in user may reserve; whose reservation it is, the service checks.
 *
 * @param {{ reservations: ReturnType<import('../../services/reservations.js').createReservationService>, config: object }} deps
 */
export function createReservationsRouter({ reservations, config }) {
  const router = Router();
  const users = requireRole(...ROLES);
  const body = createHoldSchema(config);

  router.post(
    '/events/:id/reservations',
    users,
    createHoldLimiter(config),
    validate({ params, headers, body }),
    async (req, res) => {
      const { reservation, created } = await reservations.hold(
        context(req),
        req.valid.params.id,
        req.valid.body,
        req.valid.headers['idempotency-key'],
      );
      res
        .status(created ? 201 : 200)
        .location(`/api/v1/reservations/${reservation.id}`)
        .json({ reservation });
    },
  );

  router.get('/reservations', users, validate({ query: listQuery }), async (req, res) => {
    res.json(await reservations.list(req.user, req.valid.query));
  });
  router.get('/reservations/:id', users, validate({ params }), async (req, res) => {
    const reservation = await reservations.get(req.user, req.valid.params.id);
    res.json({ reservation, cardForm: reservations.cardForm });
  });
  router.get('/reservations/:id/tickets.pdf', users, validate({ params, query: pdfQuery }), async (req, res) => {
    const reservation = await reservations.getConfirmed(req.user, req.valid.params.id);
    const holder = `${req.user.firstName} ${req.user.lastName}`;
    const pdf = await ticketsPdf({ reservation, holder, timeZone: req.valid.query.timeZone });
    res.attachment(ticketsFileName(reservation.event.title)).send(pdf);
  });
  router.post('/reservations/:id/confirm', users, validate({ params, body: confirmSchema }), async (req, res) => {
    res.json({ reservation: await reservations.confirm(context(req), req.valid.params.id, req.valid.body) });
  });
  router.post('/reservations/:id/cancel', users, validate({ params }), async (req, res) => {
    res.json({ reservation: await reservations.cancel(context(req), req.valid.params.id) });
  });

  return router;
}
