import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config/index.js';
import { createSequelize } from '../../src/db/sequelize.js';
import { AppError, ERROR_STATUS } from '../../src/domain/errors.js';
import { createErrorHandler } from '../../src/http/middleware/errors.js';
import { validate } from '../../src/http/middleware/validate.js';
import { FakeClock } from '../helpers/fakeClock.js';
import { buildTestApp, createSilentLogger } from '../helpers/testApp.js';

/** A Sequelize instance that never connects; only the health check is answered. */
function offlineDb(authenticate) {
  return Object.assign(createSequelize('postgres://unused'), { authenticate });
}
const healthyDb = offlineDb(async () => {});
const brokenDb = offlineDb(async () => {
  throw new Error('connection refused');
});

describe('HTTP basics (no database)', () => {
  it('health: reports ok with the injected clock time', async () => {
    const { app, clock } = buildTestApp({ sequelize: healthyDb });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'up', time: clock.now().toISOString() });
  });

  it('health: answers 503 in the standard envelope when the database is down', async () => {
    const { app } = buildTestApp({ sequelize: brokenDb });
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'SERVICE_UNAVAILABLE', details: [] });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('allows the card form of Stripe only if payments go through Stripe', async () => {
    const policy = async (env) =>
      (await request(buildTestApp({ sequelize: healthyDb, env }).app).get('/api/v1/health')).headers['content-security-policy'];
    expect(await policy({})).not.toContain('stripe.com');
    const keys = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PUBLISHABLE_KEY: 'pk_test_x' };
    const withStripe = await policy({ PAYMENT_PROVIDER: 'stripe', ...keys });
    expect(withStripe).toMatch(/script-src 'self' https:\/\/js\.stripe\.com/);
    expect(withStripe).toContain("default-src 'self'");
  });

  it('unknown routes return the 404 envelope', async () => {
    const { app } = buildTestApp({ sequelize: healthyDb });
    const res = await request(app).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('malformed JSON returns 400 VALIDATION_ERROR, not a stack trace', async () => {
    const { app } = buildTestApp({ sequelize: healthyDb });
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/at .*\.js/);
  });

  it('oversized bodies return 413', async () => {
    const { app } = buildTestApp({ sequelize: healthyDb });
    const res = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ blob: 'x'.repeat(200_000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('sets security headers and hides the framework', async () => {
    const { app } = buildTestApp({ sequelize: healthyDb });
    const res = await request(app).get('/api/v1/health');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('every request gets a unique request id', async () => {
    const { app } = buildTestApp({ sequelize: healthyDb });
    const [a, b] = await Promise.all([
      request(app).get('/api/v1/health'),
      request(app).get('/api/v1/health'),
    ]);
    expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
  });
});

describe('error handling', () => {
  function appThatThrows(error) {
    const logger = createSilentLogger();
    const app = express();
    app.use((req, res, next) => {
      req.id = 'req-1';
      next();
    });
    app.get('/boom', () => {
      throw error;
    });
    app.use(createErrorHandler(logger));
    return { app, logger };
  }

  it('maps an AppError to its stable code, status and details', async () => {
    const { app } = appThatThrows(
      new AppError('SEAT_UNAVAILABLE', 'Seat taken', [{ field: 'seatIds', issue: 'A-B-7' }]),
    );
    const res = await request(app).get('/boom');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'SEAT_UNAVAILABLE',
        message: 'Seat taken',
        details: [{ field: 'seatIds', issue: 'A-B-7' }],
        requestId: 'req-1',
      },
    });
  });

  it('answers unknown errors with a generic 500 and logs the cause', async () => {
    const { app, logger } = appThatThrows(new Error('secret db password leaked in message'));
    const res = await request(app).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toMatch(/secret/);
    expect(logger.errors).toHaveLength(1);
  });

  it('never logs the SQL parameters of a database error', async () => {
    const error = Object.assign(new Error('insert failed'), {
      sql: 'INSERT INTO users ...',
      parameters: ['$argon2id$some-hash'],
      original: { code: '08006', parameters: ['$argon2id$some-hash'] },
    });
    const { app, logger } = appThatThrows(error);
    await request(app).get('/boom');
    expect(logger.errors[0][0].error).toMatchObject({ message: 'insert failed', code: '08006' });
    expect(JSON.stringify(logger.errors)).not.toContain('argon2id');
  });

  it('refuses to construct an AppError with an unknown code', () => {
    expect(() => new AppError('MADE_UP', 'x')).toThrow(TypeError);
  });

  it('keeps the documented status for every code', () => {
    expect(ERROR_STATUS.INSUFFICIENT_CAPACITY).toBe(409);
    expect(ERROR_STATUS.RATE_LIMITED).toBe(429);
  });
});

describe('validate middleware', () => {
  const schema = {
    body: z.object({ quantity: z.number().int().min(1).max(4) }),
    query: z.object({ page: z.coerce.number().int().min(1).default(1) }),
  };

  function appWithValidation() {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.id = 'req-2';
      next();
    });
    app.post('/hold', validate(schema), (req, res) => res.json(req.valid));
    app.use(createErrorHandler(createSilentLogger()));
    return app;
  }

  it('passes parsed values with defaults on req.valid', async () => {
    const res = await request(appWithValidation()).post('/hold').send({ quantity: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ body: { quantity: 2 }, query: { page: 1 } });
  });

  it('returns field-level details for every failing part', async () => {
    const res = await request(appWithValidation()).post('/hold?page=0').send({ quantity: 9 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    const fields = res.body.error.details.map((d) => d.field);
    expect(fields).toEqual(expect.arrayContaining(['body.quantity', 'query.page']));
  });
});

describe('FakeClock', () => {
  it('only moves when told to', () => {
    const clock = new FakeClock('2027-01-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2027-01-01T00:00:00.000Z');
    clock.advance(90);
    expect(clock.now().toISOString()).toBe('2027-01-01T00:01:30.000Z');
    clock.set('2030-06-01T00:00:00.000Z');
    expect(clock.now().getUTCFullYear()).toBe(2030);
  });
});

describe('production mode', () => {
  it('serves the built client: hashed files for a year, the page itself always fresh', async () => {
    const clientDistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-'));
    fs.mkdirSync(path.join(clientDistDir, 'assets'));
    fs.writeFileSync(path.join(clientDistDir, 'index.html'), '<p>app</p>');
    fs.writeFileSync(path.join(clientDistDir, 'assets', 'index-abc.js'), '1');
    const config = loadConfig({ DATABASE_URL: 'postgres://unused', SESSION_SECRET: 'x'.repeat(32) });
    const app = createApp({ config, sequelize: healthyDb, clientDistDir });

    const asset = await request(app).get('/assets/index-abc.js');
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    for (const url of ['/', '/events/1']) {
      const page = await request(app).get(url);
      expect(page.text).toBe('<p>app</p>');
      expect(page.headers['cache-control']).toBe('public, max-age=0');
    }
    fs.rmSync(clientDistDir, { recursive: true });
  });
});
