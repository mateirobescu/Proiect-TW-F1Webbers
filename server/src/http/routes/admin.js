import { AUDIT_ACTIONS, AUDIT_OUTCOMES, ROLES, pageQueryFields, updateUserSchema } from '@f1/shared';
import { Router } from 'express';
import { z } from 'zod';
import { requireRole } from '../middleware/session.js';
import { validate } from '../middleware/validate.js';

// PostgreSQL text cannot contain NUL, so refuse it here instead of failing there.
const searchText = z.string().trim().max(100).regex(/^[^\0]*$/, 'Contains an invalid character').optional();
const instant = z.iso.datetime({ offset: true, error: 'Use an ISO date and time' }).optional();

const userListQuery = z.strictObject({
  q: searchText,
  role: z.enum(ROLES).optional(),
  isActive: z.stringbool({ truthy: ['true'], falsy: ['false'] }).optional(),
  ...pageQueryFields({ sortFields: ['email', 'firstName', 'lastName', 'role', 'createdAt'], defaultSort: 'email' }),
});

const auditQuery = z
  .strictObject({
    actor: searchText,
    target: z.uuid().optional(),
    action: z.enum(AUDIT_ACTIONS).optional(),
    outcome: z.enum(AUDIT_OUTCOMES).optional(),
    from: instant,
    to: instant,
    // The order of the entries is the order of the changes; nothing else to sort by.
    ...pageQueryFields({ sortFields: ['id'], defaultSort: 'id', defaultOrder: 'desc' }),
  })
  .refine(({ from, to }) => !from || !to || new Date(from) < new Date(to), {
    path: ['to'],
    message: 'Must be after "from"',
  });

/**
 * `/admin`: user administration (FR-M1) and the audit log, which can only be
 * read (FR-U4, FR-U6). Every route requires ADMIN.
 *
 * @param {{
 *   users: ReturnType<import('../../services/users.js').createUserService>,
 *   auditTrail: ReturnType<import('../../services/auditTrail.js').createAuditTrailService>,
 * }} deps
 */
export function createAdminRouter({ users, auditTrail }) {
  const router = Router();
  router.use(requireRole('ADMIN'));

  router.get('/users', validate({ query: userListQuery }), async (req, res) => {
    res.json(await users.list(req.valid.query));
  });

  router.patch(
    '/users/:id',
    validate({ params: z.object({ id: z.uuid() }), body: updateUserSchema }),
    async (req, res) => {
      const ctx = { actor: req.user, requestId: req.id };
      res.json({ user: await users.update(ctx, req.valid.params.id, req.valid.body) });
    },
  );

  router.get('/audit-log', validate({ query: auditQuery }), async (req, res) => {
    res.json(await auditTrail.search(req.valid.query));
  });

  return router;
}
