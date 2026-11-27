import { loginSchema, registerSchema } from '@f1/shared';
import { Router } from 'express';
import { createAccountLimiters } from '../middleware/rateLimit.js';
import { createSessionCookie, readSessionToken } from '../middleware/session.js';
import { validate } from '../middleware/validate.js';

/**
 * `/auth`: sign-up, login, logout and the current user (FR-A1 to FR-A4).
 *
 * @param {{ auth: ReturnType<import('../../services/auth.js').createAuthService>, config: object }} deps
 */
export function createAuthRouter({ auth, config }) {
  const router = Router();
  const cookie = createSessionCookie(config);
  const limiters = createAccountLimiters(config);

  router.post('/register', validate({ body: registerSchema }), limiters.register, async (req, res) => {
    const { user, session } = await auth.register({ requestId: req.id }, req.valid.body);
    cookie.set(res, session);
    res.status(201).json({ user });
  });

  router.post('/login', validate({ body: loginSchema }), limiters.login, async (req, res) => {
    const { user, session } = await auth.login(req.valid.body);
    cookie.set(res, session);
    res.json({ user });
  });

  // Works without a valid session too, so logging out twice is not an error.
  router.post('/logout', async (req, res) => {
    const token = readSessionToken(req);
    if (token) await auth.logout(token);
    cookie.clear(res);
    res.status(204).end();
  });

  // Guests get `{ user: null }`: not being logged in is a normal answer here.
  router.get('/me', (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}
