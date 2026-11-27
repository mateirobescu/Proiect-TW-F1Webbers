import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { exec, rows } from './db.js';

export const PASSWORD = 'correct horse battery';

/** A valid sign-up body; pass what the test cares about. */
export const newAccount = (overrides = {}) => ({
  firstName: 'Ana',
  lastName: 'Pop',
  email: uniqueEmail(),
  password: PASSWORD,
  ...overrides,
});

export const uniqueEmail = (prefix = 'user') => `${prefix}-${randomUUID()}@example.test`;

/**
 * Registers a user through the API and returns a client that keeps the session
 * cookie. Other roles are set in the database, since only admins can grant them.
 *
 * @returns {Promise<{ agent: import('supertest').Agent, id: string, email: string }>}
 */
export async function signUp({ app, db, role = 'ATTENDEE', ...account }) {
  const agent = request.agent(app);
  const body = newAccount(account);
  const res = await agent.post('/api/v1/auth/register').send(body);
  if (res.status !== 201) throw new Error(`Sign-up failed: ${res.status} ${JSON.stringify(res.body)}`);
  const { id } = res.body.user;
  if (role !== 'ATTENDEE') await exec(db, 'UPDATE users SET role = :role WHERE id = :id', { role, id });
  return { agent, id, email: body.email };
}

/** Audit entries about one target, oldest first. */
export function auditEntries(db, targetId) {
  return rows(
    db,
    `SELECT actor_type, actor_id, action, outcome, reason, request_id, details, occurred_at
       FROM audit_log WHERE target_id = :targetId ORDER BY id`,
    { targetId },
  );
}
