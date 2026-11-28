import { EVENT_STATUSES, RESERVATION_STATUSES, checkInSchema, createEventSchemas, pageQueryFields } from '@f1/shared';
import { Router } from 'express';
import { z } from 'zod';
import { LAYOUT_TEMPLATES } from '../../domain/layoutTemplates.js';
import { requireRole } from '../middleware/session.js';
import { validate } from '../middleware/validate.js';

// PostgreSQL text cannot contain NUL, so refuse it here instead of failing there.
const searchText = z.string().trim().max(100).regex(/^[^\0]*$/, 'Contains an invalid character').optional();
const instant = z.iso.datetime({ offset: true, error: 'Use an ISO date and time' }).optional();

const publicListQuery = z
  .strictObject({
    q: searchText,
    venue: searchText,
    from: instant,
    to: instant,
    availableOnly: z.stringbool({ truthy: ['true'], falsy: ['false'] }).optional(),
    ...pageQueryFields({ sortFields: ['startsAt', 'price', 'availability'], defaultSort: 'startsAt' }),
  })
  .refine(({ from, to }) => !from || !to || new Date(from) < new Date(to), {
    path: ['to'],
    message: 'Must be after "from"',
  });

const managedListQuery = z.strictObject({
  q: searchText,
  status: z.enum(EVENT_STATUSES).optional(),
  ...pageQueryFields({
    sortFields: ['startsAt', 'title', 'createdAt'],
    defaultSort: 'createdAt',
    defaultOrder: 'desc',
  }),
});

const reservationListQuery = z.strictObject({
  q: searchText,
  status: z.enum(RESERVATION_STATUSES).optional(),
  ...pageQueryFields({ sortFields: ['createdAt', 'totalCents'], defaultSort: 'createdAt', defaultOrder: 'desc' }),
});

const params = z.object({ id: z.uuid() });
const context = (req) => ({ actor: req.user, requestId: req.id });

/**
 * Public event pages, and the organizer's side of events (architecture.md §5).
 * Ownership of an event is checked in the service.
 *
 * @param {{
 *   events: ReturnType<import('../../services/events.js').createEventService>,
 *   sales: ReturnType<import('../../services/sales.js').createSalesService>,
 *   checkIns: ReturnType<import('../../services/checkIns.js').createCheckInService>,
 *   config: { maxCapacity: number },
 * }} deps
 */
export function createEventsRouter({ events, sales, checkIns, config }) {
  const router = Router();
  const organizers = requireRole('ORGANIZER', 'ADMIN');
  const schemas = createEventSchemas(config);

  router.get('/events', validate({ query: publicListQuery }), async (req, res) => {
    res.json(await events.listPublished(req.valid.query));
  });
  router.get('/events/:id', validate({ params }), async (req, res) => {
    res.json({ event: await events.get(req.user, req.valid.params.id) });
  });
  router.get('/events/:id/seats', validate({ params }), async (req, res) => {
    res.json(await events.seats(req.user, req.valid.params.id));
  });

  router.get('/organizer/events', organizers, validate({ query: managedListQuery }), async (req, res) => {
    res.json(await events.listManaged(req.user, req.valid.query));
  });
  router.get('/events/:id/sales', organizers, validate({ params }), async (req, res) => {
    res.json({ sales: await sales.summary(req.user, req.valid.params.id) });
  });
  router.get(
    '/events/:id/reservations',
    organizers,
    validate({ params, query: reservationListQuery }),
    async (req, res) => {
      res.json(await sales.reservations(req.user, req.valid.params.id, req.valid.query));
    },
  );
  router.post('/events/:id/check-ins', organizers, validate({ params, body: checkInSchema }), async (req, res) => {
    const ticket = await checkIns.checkIn(context(req), req.valid.params.id, req.valid.body.code);
    res.status(201).json({ ticket });
  });
  router.get('/layout-templates', organizers, (req, res) => {
    res.json({ templates: LAYOUT_TEMPLATES, maxCapacity: config.maxCapacity });
  });

  router.post('/events', organizers, validate({ body: schemas.create }), async (req, res) => {
    const event = await events.create(context(req), req.valid.body);
    res.status(201).location(`/api/v1/events/${event.id}`).json({ event });
  });
  router.patch('/events/:id', organizers, validate({ params, body: schemas.update }), async (req, res) => {
    res.json({ event: await events.update(context(req), req.valid.params.id, req.valid.body) });
  });
  router.delete('/events/:id', organizers, validate({ params }), async (req, res) => {
    await events.remove(context(req), req.valid.params.id);
    res.status(204).end();
  });
  router.post('/events/:id/publish', organizers, validate({ params }), async (req, res) => {
    res.json({ event: await events.publish(context(req), req.valid.params.id) });
  });
  router.post('/events/:id/cancel', organizers, validate({ params }), async (req, res) => {
    res.json({ event: await events.cancel(context(req), req.valid.params.id) });
  });

  return router;
}
