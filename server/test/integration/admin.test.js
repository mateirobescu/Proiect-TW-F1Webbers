import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServices } from '../../src/services/index.js';
import { PASSWORD, auditEntries, newAccount, signUp, uniqueEmail } from '../helpers/accounts.js';
import { exec, expectPgError, openDatabase, rows } from '../helpers/db.js';
import { buildTestApp } from '../helpers/testApp.js';

let db;
let app;
let services;
let admin;

beforeAll(async () => {
  db = openDatabase();
  const built = buildTestApp({ sequelize: db, env: { LOGIN_MAX_FAILURES: '1000' } });
  ({ app } = built);
  services = createServices({ sequelize: db, clock: built.clock, config: built.config });
  admin = await signUp({ app, db, role: 'ADMIN' });
});

afterAll(() => db.close());

const patch = (agent, id, body) => agent.patch(`/api/v1/admin/users/${id}`).send(body);
const list = (query) => admin.agent.get('/api/v1/admin/users').query(query);
const setSignUp = (agent, registrationOpen) => agent.patch('/api/v1/admin/settings').send({ registrationOpen });
const whoAmI = async (agent) => (await agent.get('/api/v1/auth/me')).body.user;
const roleOf = async (id) => (await rows(db, 'SELECT role FROM users WHERE id = :id', { id }))[0].role;

describe('authorization matrix: /admin', () => {
  it.each([
    ['guest', null, 401, 'UNAUTHENTICATED'],
    ['attendee', 'ATTENDEE', 403, 'FORBIDDEN'],
    ['organizer', 'ORGANIZER', 403, 'FORBIDDEN'],
  ])('%s is refused and changes nothing', async (_name, role, status, code) => {
    const target = await signUp({ app, db });
    const agent = role ? (await signUp({ app, db, role })).agent : request(app);
    for (const res of [
      await setSignUp(agent, false),
      await agent.get('/api/v1/admin/users'),
      await patch(agent, target.id, { role: 'ADMIN' }),
    ]) {
      expect(res.status).toBe(status);
      expect(res.body.error.code).toBe(code);
      expect(res.body.data).toBeUndefined();
    }
    expect(await roleOf(target.id)).toBe('ATTENDEE');
  });

  it('FR-A3: an attendee cannot promote themselves', async () => {
    const { agent, id } = await signUp({ app, db });
    expect((await patch(agent, id, { role: 'ADMIN' })).status).toBe(403);
    expect(await roleOf(id)).toBe('ATTENDEE');
  });
});

describe('FR-M1: changing users', () => {
  it('W4.1: promoting an attendee applies at once and is audited with before/after', async () => {
    const target = await signUp({ app, db });
    const res = await patch(admin.agent, target.id, { role: 'ORGANIZER' });

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: target.id, role: 'ORGANIZER', isActive: true });
    expect(res.body.user).not.toHaveProperty('passwordHash');
    expect((await whoAmI(target.agent)).role).toBe('ORGANIZER');

    const entries = await auditEntries(db, target.id);
    expect(entries.at(-1)).toMatchObject({
      actor_type: 'USER',
      actor_id: admin.id,
      action: 'USER_ROLE_CHANGED',
      outcome: 'SUCCESS',
      request_id: res.headers['x-request-id'],
      details: { before: { role: 'ATTENDEE' }, after: { role: 'ORGANIZER' } },
    });
  });

  it('deactivation revokes every session; reactivation does not bring them back', async () => {
    const target = await signUp({ app, db });
    expect((await patch(admin.agent, target.id, { isActive: false })).status).toBe(200);
    expect(await whoAmI(target.agent)).toBeNull();

    expect((await patch(admin.agent, target.id, { isActive: true })).status).toBe(200);
    expect(await whoAmI(target.agent)).toBeNull();
    const login = await target.agent
      .post('/api/v1/auth/login')
      .send({ email: target.email, password: PASSWORD });
    expect(login.status).toBe(200);

    const actions = (await auditEntries(db, target.id)).map((entry) => entry.action);
    expect(actions).toEqual(['USER_REGISTERED', 'USER_DEACTIVATED', 'USER_REACTIVATED']);
  });

  it('role and status together write one entry each', async () => {
    const target = await signUp({ app, db });
    await patch(admin.agent, target.id, { role: 'ORGANIZER', isActive: false });
    const actions = (await auditEntries(db, target.id)).map((entry) => entry.action);
    expect(actions).toEqual(['USER_REGISTERED', 'USER_ROLE_CHANGED', 'USER_DEACTIVATED']);
  });

  it('repeating a change succeeds without a second entry', async () => {
    const target = await signUp({ app, db });
    await patch(admin.agent, target.id, { role: 'ORGANIZER' });
    expect((await patch(admin.agent, target.id, { role: 'ORGANIZER' })).status).toBe(200);
    expect(await auditEntries(db, target.id)).toHaveLength(2);
  });

  it('AUD-3: an admin cannot change themselves, and the refusal is recorded', async () => {
    const other = await signUp({ app, db, role: 'ADMIN' });
    const res = await patch(other.agent, other.id, { role: 'ATTENDEE' });
    expect(res.status).toBe(403);
    expect(await roleOf(other.id)).toBe('ADMIN');
    expect((await auditEntries(db, other.id)).at(-1)).toMatchObject({
      actor_id: other.id,
      action: 'USER_ROLE_CHANGED',
      outcome: 'REJECTED',
      reason: 'FORBIDDEN',
      details: { requested: { role: 'ATTENDEE' } },
    });
  });

  it('unknown users, malformed ids and invalid bodies', async () => {
    expect((await patch(admin.agent, randomUUID(), { role: 'ADMIN' })).status).toBe(404);
    expect((await patch(admin.agent, 'nope', { role: 'ADMIN' })).status).toBe(400);
    const target = await signUp({ app, db });
    for (const body of [{}, { role: 'ROOT' }, { email: 'new@example.test' }]) {
      expect((await patch(admin.agent, target.id, body)).status).toBe(400);
    }
  });
});

describe('FR-M4: closing sign-up', () => {
  const register = (account = newAccount()) => request(app).post('/api/v1/auth/register').send(account);
  const settingEntries = () =>
    rows(db, `SELECT action, actor_id, outcome, details, request_id FROM audit_log WHERE target_type = 'setting' ORDER BY id`);
  afterEach(() => exec(db, 'UPDATE settings SET registration_open = true'));

  it('no account is created while it is closed, and existing ones work as before', async () => {
    const existing = await signUp({ app, db });
    expect((await setSignUp(admin.agent, false)).body).toEqual({ settings: { registrationOpen: false } });

    const account = newAccount();
    const refused = await register(account);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'REGISTRATION_CLOSED']);
    expect(refused.headers['set-cookie']).toBeUndefined();
    expect(await rows(db, 'SELECT id FROM users WHERE email = :email', { email: account.email })).toEqual([]);
    // The same answer for an e-mail that is in use, so it tells nothing about it.
    expect((await register(newAccount({ email: existing.email }))).body.error.code).toBe('REGISTRATION_CLOSED');

    const login = await request(app).post('/api/v1/auth/login').send({ email: existing.email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect((await request(app).get('/api/v1/auth/me')).body).toEqual({ user: null, registrationOpen: false });

    await setSignUp(admin.agent, true);
    expect((await register(account)).status).toBe(201);
    expect((await request(app).get('/api/v1/auth/me')).body).toEqual({ user: null, registrationOpen: true });
  });

  it('each change is audited once, with who did it', async () => {
    const before = (await settingEntries()).length;
    const closed = await setSignUp(admin.agent, false);
    await setSignUp(admin.agent, false);
    await setSignUp(admin.agent, true);
    const entry = (action, from, to) => ({
      action,
      actor_id: admin.id,
      outcome: 'SUCCESS',
      request_id: expect.any(String),
      details: { before: { registrationOpen: from }, after: { registrationOpen: to } },
    });
    const added = (await settingEntries()).slice(before);
    expect(added).toEqual([entry('REGISTRATION_CLOSED', true, false), entry('REGISTRATION_OPENED', false, true)]);
    expect(added[0].request_id).toBe(closed.headers['x-request-id']);
  });

  it('if the entry cannot be written, sign-up stays as it was', async () => {
    vi.spyOn(db.models.AuditEntry, 'create').mockRejectedValueOnce(new Error('disk full'));
    expect((await setSignUp(admin.agent, false)).status).toBe(500);
    expect((await register()).status).toBe(201);
  });

  it('sign-ups racing the closing: none appears after it', async () => {
    for (let i = 0; i < 10; i += 1) {
      // `then` sends the request now; otherwise it would wait until somebody asks for the answer.
      const racing = Array.from({ length: 5 }, () => register().then((res) => res));
      // Hashing the password takes a while, so spread the closing over that window.
      await new Promise((resolve) => setTimeout(resolve, i * 8));
      await setSignUp(admin.agent, false);
      const count = async () => (await rows(db, 'SELECT count(*)::int AS n FROM users'))[0].n;
      const whenClosed = await count();
      const statuses = (await Promise.all(racing)).map(({ status }) => status);
      expect(statuses.every((status) => [201, 403].includes(status))).toBe(true);
      expect(await count()).toBe(whenClosed);
      await setSignUp(admin.agent, true);
    }
  });

  it('the command line can still add accounts', async () => {
    await setSignUp(admin.agent, false);
    const { user } = await services.auth.register({}, newAccount(), { evenIfClosed: true });
    expect(user.role).toBe('ATTENDEE');
  });

  it.each([{}, { registrationOpen: 'no' }, { registrationOpen: true, more: 1 }])('refuses the body %j', async (body) => {
    expect((await admin.agent.patch('/api/v1/admin/settings').send(body)).status).toBe(400);
  });

  it('the settings are one row that the API can neither add to nor delete', async () => {
    await expectPgError(exec(db, 'DELETE FROM settings'), '42501');
    await expectPgError(exec(db, 'INSERT INTO settings (id) VALUES (gen_random_uuid())'), '42501');
  });
});

describe('races', () => {
  it('two admins demoting each other: exactly one succeeds', async () => {
    for (let i = 0; i < 10; i += 1) {
      const [a, b] = await Promise.all([
        signUp({ app, db, role: 'ADMIN' }),
        signUp({ app, db, role: 'ADMIN' }),
      ]);
      // Straight to the service, so both pass the role check of the route.
      const demote = (from, to) =>
        services.users.update({ actor: { id: from.id, role: 'ADMIN' } }, to.id, { role: 'ATTENDEE' });
      const results = await Promise.allSettled([demote(a, b), demote(b, a)]);

      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(results.find((result) => result.reason).reason.code).toBe('FORBIDDEN');
      expect([await roleOf(a.id), await roleOf(b.id)].sort()).toEqual(['ADMIN', 'ATTENDEE']);
    }
  });

  it('a login racing a deactivation never leaves a live session', async () => {
    for (let i = 0; i < 10; i += 1) {
      const target = await signUp({ app, db });
      await Promise.all([
        request(app).post('/api/v1/auth/login').send({ email: target.email, password: PASSWORD }),
        // argon2 takes a while, so spread the deactivation over that window.
        new Promise((resolve) => setTimeout(resolve, i * 8)).then(() =>
          patch(admin.agent, target.id, { isActive: false }),
        ),
      ]);
      const live = await rows(
        db,
        'SELECT 1 FROM sessions WHERE user_id = :id AND revoked_at IS NULL',
        { id: target.id },
      );
      expect(live).toEqual([]);
    }
  });
});

describe('FR-M1: listing users', () => {
  const tag = randomUUID().slice(0, 8);
  const emails = ['a', 'b', 'c', 'd', 'e'].map((letter) => `${letter}_${tag}@example.test`);

  beforeAll(async () => {
    for (const email of emails) await signUp({ app, db, email });
    await exec(db, `UPDATE users SET role = 'ORGANIZER' WHERE email IN (:emails)`, { emails: emails.slice(0, 2) });
    await exec(db, 'UPDATE users SET is_active = false WHERE email = :email', { email: emails[4] });
  });

  const emailsOf = (res) => res.body.data.map((user) => user.email);

  it('pages through a search without gaps, and reports the total', async () => {
    const pages = await Promise.all([1, 2, 3, 4].map((page) => list({ q: tag, page, pageSize: 2 })));
    expect(pages.flatMap(emailsOf)).toEqual(emails);
    expect(pages[3].body).toEqual({ data: [], page: 4, pageSize: 2, total: 5 });
  });

  it('rows with equal sort values are neither repeated nor skipped', async () => {
    const pages = await Promise.all(
      [1, 2, 3].map((page) => list({ q: tag, sort: 'createdAt', page, pageSize: 2 })),
    );
    expect(pages.flatMap(emailsOf).sort()).toEqual(emails);
  });

  it('filters by role and status, and sorts both ways', async () => {
    expect(emailsOf(await list({ q: tag, role: 'ORGANIZER' }))).toEqual(emails.slice(0, 2));
    expect(emailsOf(await list({ q: tag, isActive: 'false' }))).toEqual([emails[4]]);
    expect(emailsOf(await list({ q: tag, order: 'desc' }))).toEqual([...emails].reverse());
  });

  it('search ignores case and takes wildcards literally', async () => {
    expect((await list({ q: tag.toUpperCase() })).body.total).toBe(5);
    expect(emailsOf(await list({ q: `a_${tag}` }))).toEqual([emails[0]]);
    for (const q of [`%${tag}`, `a%${tag}`, `\\${tag}`]) {
      expect((await list({ q })).body.total).toBe(0);
    }
  });

  it('searches first, last and full names, and sorts by them', async () => {
    const people = [['Ioana', `Zamfir${tag}`], ['Dan', `Albu${tag}`]];
    for (const [firstName, lastName] of people) await signUp({ app, db, firstName, lastName });

    const names = (res) => res.body.data.map((user) => user.firstName);
    expect(names(await list({ q: `ioana zamfir${tag}` }))).toEqual(['Ioana']);
    expect(names(await list({ q: `albu${tag}` }))).toEqual(['Dan']);
    const sorted = await list({ q: tag, sort: 'lastName', order: 'desc' });
    expect(names(sorted).filter((name) => ['Ioana', 'Dan'].includes(name))).toEqual(['Ioana', 'Dan']);
  });

  it('never returns password hashes', async () => {
    const res = await list({ q: tag });
    expect(Object.keys(res.body.data[0]).sort()).toEqual([
      'createdAt',
      'email',
      'firstName',
      'id',
      'isActive',
      'lastName',
      'role',
    ]);
  });

  it.each([{ sort: 'passwordHash' }, { page: 0 }, { pageSize: 101 }, { role: 'ROOT' }, { q: '\0' }, { nope: 1 }])(
    'refuses the invalid query %j',
    async (query) => {
      const res = await list(query);
      expect(res.status).toBe(400);
      expect(res.body.error.details.length).toBeGreaterThan(0);
    },
  );
});

describe('the first admin', () => {
  it('is granted from the command line and audited as SYSTEM', async () => {
    const target = await signUp({ app, db });
    await services.users.grantAdmin(target.email);
    expect(await roleOf(target.id)).toBe('ADMIN');
    expect((await auditEntries(db, target.id)).at(-1)).toMatchObject({
      actor_type: 'SYSTEM',
      actor_id: null,
      action: 'USER_ROLE_CHANGED',
    });
  });

  it('must already have an account', async () => {
    await expect(services.users.grantAdmin(uniqueEmail())).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
