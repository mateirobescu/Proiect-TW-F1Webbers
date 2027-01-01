import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import { SystemClock } from './domain/clock.js';
import { createErrorHandler, notFoundHandler } from './http/middleware/errors.js';
import { requestId } from './http/middleware/requestId.js';
import { sameOrigin } from './http/middleware/sameOrigin.js';
import { authenticate } from './http/middleware/session.js';
import { createAdminRouter } from './http/routes/admin.js';
import { createAuthRouter } from './http/routes/auth.js';
import { createEventsRouter } from './http/routes/events.js';
import { createHealthRouter } from './http/routes/health.js';
import { createHistoryRouter } from './http/routes/history.js';
import { createReservationsRouter } from './http/routes/reservations.js';
import { createTicketsRouter } from './http/routes/tickets.js';
import { createServices } from './services/index.js';

/** What the card form of Stripe needs (https://docs.stripe.com/security/guide). Without Stripe, nothing from outside. */
const STRIPE_SOURCES = {
  connectSrc: ["'self'", 'https://api.stripe.com'],
  frameSrc: ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://hooks.stripe.com'],
  scriptSrc: ["'self'", 'https://js.stripe.com', 'https://*.js.stripe.com'],
};

/**
 * Express application factory. It never calls `listen`, so tests can drive it
 * with supertest and inject their own dependencies.
 *
 * @param {object} deps
 * @param {ReturnType<import('./config/index.js').loadConfig>} deps.config
 * @param {import('sequelize').Sequelize} deps.sequelize
 * @param {{ now(): Date }} [deps.clock] Time source (default: system clock).
 * @param {ReturnType<typeof createServices>} [deps.services] Pass them to share them, for
 *   example with the sweeper.
 * @param {{ error: (...args: unknown[]) => void }} [deps.logger]
 * @param {string} [deps.clientDistDir] Built SPA to serve in production mode.
 * @returns {import('express').Express}
 */
export function createApp({
  config,
  sequelize,
  clock = new SystemClock(),
  services = createServices({ sequelize, clock, config }),
  logger = console,
  clientDistDir,
}) {
  const { auditTrail, auth, checkIns, events, reservations, sales, settings, tickets, users } = services;
  const app = express();
  app.disable('x-powered-by');
  // Behind a web server, `req.ip` is the visitor and not the web server. The rate limits need that.
  app.set('trust proxy', config.trustProxy);

  app.use(requestId);
  const withStripe = config.paymentProvider === 'stripe';
  app.use(helmet(withStripe ? { contentSecurityPolicy: { directives: STRIPE_SOURCES } } : {}));
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/v1', createHealthRouter({ sequelize, clock }));

  // Answers below depend on who is asking, so browsers must not store them.
  app.use('/api/v1', sameOrigin, authenticate(auth), (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/v1/auth', createAuthRouter({ auth, settings, config }));
  app.use('/api/v1', createEventsRouter({ events, sales, checkIns, config }));
  app.use('/api/v1', createReservationsRouter({ reservations, config }));
  app.use('/api/v1', createTicketsRouter({ tickets }));
  app.use('/api/v1', createHistoryRouter({ auditTrail }));
  app.use('/api/v1/admin', createAdminRouter({ users, settings, auditTrail }));

  // Unknown API routes get the JSON envelope, never the SPA page.
  app.use('/api', notFoundHandler);

  if (clientDistDir && fs.existsSync(clientDistDir)) {
    // Vite puts a hash of the content in these names, so they never change.
    app.use('/assets', express.static(path.join(clientDistDir, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(clientDistDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      return res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
