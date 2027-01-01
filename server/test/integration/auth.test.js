import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PASSWORD, auditEntries, newAccount, signUp, uniqueEmail } from '../helpers/accounts.js';
import { exec, openDatabase, rows } from '../helpers/db.js';
import { buildTestApp } from '../helpers/testApp.js';

let db;
let app;
let clock;

beforeAll(() => {
  db = openDatabase();
  ({ app, clock } = buildTestApp({ sequelize: db }));
});

afterAll(() => db.close());

const post = (path, body) => request(app).post(`/api/v1/auth/${path}`).send(body);
const whoAmI = async (agent) => (await agent.get('/api/v1/auth/me')).body.user;

describe('sign-up', () => {
  it('FR-A1/FR-A3: creates an ATTENDEE, signs them in and never returns the hash', async () => {
    const email = uniqueEmail();
    const agent = request.agent(app);
    const res = await agent.post('/api/v1/auth/register').send(newAccount({ email }));

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      user: { id: expect.any(String), email, firstName: 'Ana', lastName: 'Pop', role: 'ATTENDEE' },
    });
    expect(await whoAmI(agent)).toEqual(res.body.user);
  });

  it('FR-A1: stores only an argon2id hash', async () => {
    const { id } = await signUp({ app, db });
    const [user] = await rows(db, 'SELECT password_hash FROM users WHERE id = :id', { id });
    expect(user.password_hash).toMatch(/^\$argon2id\$/);
    expect(user.password_hash).not.toContain(PASSWORD);
  });

  it('FR-A1: refuses an e-mail that is already used, ignoring case', async () => {
    const { email } = await signUp({ app, db });
    const res = await post('register', newAccount({ email: email.toUpperCase() }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('FR-A1: simultaneous sign-ups with one e-mail create one account', async () => {
    const email = uniqueEmail('race');
    const all = await Promise.all(
      Array.from({ length: 10 }, () => post('register', newAccount({ email }))),
    );
    expect(all.map((res) => res.status).sort()).toEqual([201, ...Array(9).fill(409)]);
  });

  it('FR-A3: a role in the request body is rejected', async () => {
    const res = await post('register', newAccount({ role: 'ADMIN' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('names the invalid fields', async () => {
    const res = await post('register', newAccount({ lastName: ' ', email: 'nope', password: 'short' }));
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((detail) => detail.field)).toEqual([
      'body.lastName',
      'body.email',
      'body.password',
    ]);
  });

  it('AUD-1: writes one entry with actor, target, time and request', async () => {
    const res = await post('register', newAccount());
    const { id } = res.body.user;
    expect(await auditEntries(db, id)).toEqual([
      {
        actor_type: 'USER',
        actor_id: id,
        action: 'USER_REGISTERED',
        outcome: 'SUCCESS',
        reason: null,
        request_id: res.headers['x-request-id'],
        details: { role: 'ATTENDEE' },
        occurred_at: clock.now(),
      },
    ]);
  });

  it('AUD-2: if the audit entry cannot be written, no account is created', async () => {
    const email = uniqueEmail();
    const spy = vi.spyOn(db.models.AuditEntry, 'create').mockRejectedValueOnce(new Error('disk full'));
    const res = await post('register', newAccount({ email }));
    spy.mockRestore();

    expect(res.status).toBe(500);
    expect(await rows(db, 'SELECT 1 FROM users WHERE email = :email', { email })).toEqual([]);
  });
});

describe('login and sessions', () => {
  it('FR-A2: sets an httpOnly, SameSite cookie and stores only a hash of it', async () => {
    const { email, id } = await signUp({ app, db });
    const res = await post('login', { email, password: PASSWORD });
    expect(res.status).toBe(200);

    const [cookie] = res.headers['set-cookie'];
    expect(cookie).toMatch(/^sid=[\w-]{43};/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(res.headers['cache-control']).toBe('no-store');

    const token = cookie.match(/^sid=([^;]+)/)[1];
    const sessions = await rows(db, 'SELECT token_hash FROM sessions WHERE user_id = :id', { id });
    expect(sessions).toHaveLength(2); // sign-up and login
    expect(JSON.stringify(sessions)).not.toContain(token);
  });

  it('the cookie is Secure in production', async () => {
    const { app: production } = buildTestApp({
      sequelize: db,
      env: { NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(32) },
    });
    const res = await request(production)
      .post('/api/v1/auth/register')
      .send(newAccount());
    expect(res.headers['set-cookie'][0]).toMatch(/Secure/);
  });

  it('FR-A4: wrong password, unknown e-mail and deactivated account look the same', async () => {
    const { email } = await signUp({ app, db });
    const inactive = await signUp({ app, db });
    await exec(db, 'UPDATE users SET is_active = false WHERE id = :id', { id: inactive.id });

    const answers = await Promise.all([
      post('login', { email, password: 'wrong password' }),
      post('login', { email: uniqueEmail(), password: PASSWORD }),
      post('login', { email: inactive.email, password: PASSWORD }),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(401);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect({ ...res.body.error, requestId: null }).toEqual({
        code: 'INVALID_CREDENTIALS',
        message: 'Wrong e-mail or password',
        details: [],
        requestId: null,
      });
    }
  });

  it('FR-A2: logout ends the session on the server, not only in the browser', async () => {
    const { email } = await signUp({ app, db });
    const login = await post('login', { email, password: PASSWORD });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const me = () => request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect((await me()).body.user.email).toBe(email);

    const logout = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
    expect(logout.status).toBe(204);
    expect((await me()).body.user).toBeNull();

    const again = await request(app).post('/api/v1/auth/logout').set('Cookie', cookie);
    expect(again.status).toBe(204);
  });

  it('FR-A2: an expired session is not accepted', async () => {
    const own = openDatabase();
    try {
      const { app: hourly, clock: time } = buildTestApp({ sequelize: own, env: { SESSION_TTL_HOURS: '1' } });
      const { agent } = await signUp({ app: hourly, db: own });
      time.advance(3599);
      expect(await whoAmI(agent)).not.toBeNull();
      time.advance(1);
      expect(await whoAmI(agent)).toBeNull();
    } finally {
      await own.close();
    }
  });

  it('guests and made-up cookies are nobody', async () => {
    expect(await whoAmI(request(app))).toBeNull();
    const res = await request(app).get('/api/v1/auth/me').set('Cookie', 'sid=made-up');
    expect(res.body).toEqual({ user: null, registrationOpen: true });
  });

  it('refuses a login posted from another site', async () => {
    const { email } = await signUp({ app, db });
    const res = await post('login', { email, password: PASSWORD }).set('Origin', 'https://evil.test');
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('FR-A4: rate limits', () => {
  /** An app with its own counters that allows three failures. */
  const strictApp = () => buildTestApp({ sequelize: db, env: { LOGIN_MAX_FAILURES: '3' } }).app;
  const login = (target, email, password) =>
    request(target).post('/api/v1/auth/login').send({ email, password });

  it('blocks an account after repeated failures, even with the right password', async () => {
    const strict = strictApp();
    const { email } = await signUp({ app, db });
    const other = await signUp({ app, db });
    for (let i = 0; i < 3; i += 1) expect((await login(strict, email, 'wrong')).status).toBe(401);

    const blocked = await login(strict, email.toUpperCase(), PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    expect((await login(strict, other.email, PASSWORD)).status).toBe(200);
  });

  it('does not count successful logins', async () => {
    const strict = strictApp();
    const { email } = await signUp({ app, db });
    for (let i = 0; i < 6; i += 1) expect((await login(strict, email, PASSWORD)).status).toBe(200);
  });

  it('a parallel burst gets no extra guesses', async () => {
    const strict = strictApp();
    const email = uniqueEmail();
    const burst = await Promise.all(Array.from({ length: 12 }, () => login(strict, email, 'wrong')));
    expect(burst.filter((res) => res.status === 401)).toHaveLength(3);
    expect(burst.filter((res) => res.status === 429)).toHaveLength(9);
  });

  it('behind a web server, counts per visitor; otherwise ignores the claimed address', async () => {
    const { email } = await signUp({ app, db });
    const from = (target, ip, password) => login(target, email, password).set('X-Forwarded-For', ip);
    for (const [trust, expected] of [['1', 200], ['0', 429]]) {
      const { app: target } = buildTestApp({ sequelize: db, env: { LOGIN_MAX_FAILURES: '3', TRUST_PROXY: trust } });
      for (let i = 0; i < 3; i += 1) expect((await from(target, '203.0.113.1', 'wrong')).status).toBe(401);
      expect((await from(target, '203.0.113.1', PASSWORD)).status).toBe(429);
      expect((await from(target, '203.0.113.2', PASSWORD)).status).toBe(expected);
    }
  });

  it('limits one address trying many accounts, and mass sign-ups', async () => {
    const strict = strictApp();
    const guesses = await Promise.all(
      Array.from({ length: 16 }, () => login(strict, uniqueEmail(), 'wrong')),
    );
    expect(guesses.filter((res) => res.status === 429)).toHaveLength(1);

    const signUps = await Promise.all(
      Array.from({ length: 16 }, () =>
        request(strict).post('/api/v1/auth/register').send(newAccount()),
      ),
    );
    expect(signUps.filter((res) => res.status === 429)).toHaveLength(1);
  });
});
