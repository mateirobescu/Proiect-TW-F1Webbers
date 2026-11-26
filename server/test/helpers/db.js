import { randomUUID } from 'node:crypto';
import { QueryTypes } from 'sequelize';
import { expect } from 'vitest';
import { createSequelize } from '../../src/db/sequelize.js';

/** Opens a connection as the restricted runtime role, which is what the API uses. */
export function openDatabase(options) {
  return createSequelize(process.env.TEST_DATABASE_URL, options);
}

/** @returns {string | undefined} The PostgreSQL SQLSTATE of a Sequelize error. */
export function pgCode(error) {
  return error?.original?.code ?? error?.parent?.code ?? error?.code;
}

/**
 * Asserts that a statement fails with one of the given SQLSTATE codes.
 *
 * @param {Promise<unknown>} promise The statement or transaction.
 * @param {string | string[]} codes Expected SQLSTATE(s), e.g. `'23505'`.
 * @param {RegExp} [messagePattern] Optional pattern the message must match.
 */
export async function expectPgError(promise, codes, messagePattern) {
  let error;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  if (!error) {
    throw new Error(`Expected PostgreSQL error ${[codes].flat().join('/')}, but the statement succeeded`);
  }
  expect([codes].flat(), `${error.message}`).toContain(pgCode(error));
  if (messagePattern) expect(error.message).toMatch(messagePattern);
}

/** Runs a statement and returns its rows (use with INSERT ... RETURNING or SELECT). */
export function rows(db, sql, replacements = {}, transaction) {
  return db.query(sql, { replacements, transaction, type: QueryTypes.SELECT });
}

/** Runs a statement and ignores the result. */
export async function exec(db, sql, replacements = {}, transaction) {
  await db.query(sql, { replacements, transaction });
}

const uniqueEmail = () => `${randomUUID()}@example.test`;

export async function createUser(db, { role = 'ATTENDEE', transaction } = {}) {
  const [user] = await rows(
    db,
    `INSERT INTO users (first_name, last_name, email, password_hash, role)
     VALUES ('Test', 'User', :email, 'not-a-real-hash', :role) RETURNING id`,
    { email: uniqueEmail(), role },
    transaction,
  );
  return user.id;
}

export async function createEvent(db, organizerId, { status = 'PUBLISHED', transaction } = {}) {
  const [event] = await rows(
    db,
    `INSERT INTO events (organizer_id, title, venue, starts_at, status, layout, published_at)
     VALUES (:organizerId, 'Test event', 'Test venue', now() + interval '30 days', :status,
             '{"version":1,"sections":[]}'::jsonb,
             CASE WHEN :status = 'DRAFT' THEN NULL ELSE now() END)
     RETURNING id`,
    { organizerId, status },
    transaction,
  );
  return event.id;
}

/** Creates `count` seats (numbers 1..count) in one section and returns their ids in order. */
export async function createSeats(db, eventId, count, { section = 'A', row = 'A', transaction } = {}) {
  const seats = await rows(
    db,
    `INSERT INTO seats (event_id, section_id, row_label, seat_number, price_cents)
     SELECT :eventId, :section, :row, n, 5000 FROM generate_series(1, :count) AS n
     RETURNING id, seat_number`,
    { eventId, section, row, count },
    transaction,
  );
  return seats.sort((a, b) => a.seat_number - b.seat_number).map((seat) => seat.id);
}

/**
 * Inserts a reservation together with one ticket per seat, in one transaction
 * (or inside the caller's), mirroring what the hold use case does.
 *
 * @returns {Promise<{ reservationId: string, ticketIds: string[] }>}
 */
export async function createReservation(
  db,
  { userId, eventId, seatIds, status = 'HELD', transaction },
) {
  const run = async (t) => {
    const [reservation] = await rows(
      db,
      `INSERT INTO reservations (user_id, event_id, status, expires_at, total_cents, confirmed_at, cancelled_at)
       VALUES (:userId, :eventId, :status, now() + interval '5 minutes', :total,
               CASE WHEN :status = 'CONFIRMED' THEN now() END,
               CASE WHEN :status = 'CANCELLED' THEN now() END)
       RETURNING id`,
      { userId, eventId, status, total: seatIds.length * 5000 },
      t,
    );
    const tickets = [];
    for (const seatId of seatIds) {
      const [ticket] = await rows(
        db,
        `INSERT INTO tickets (reservation_id, seat_id, event_id, owner_id, price_cents, reservation_status)
         VALUES (:reservationId, :seatId, :eventId, :userId, 5000, :status)
         RETURNING id`,
        { reservationId: reservation.id, seatId, eventId, userId, status },
        t,
      );
      tickets.push(ticket.id);
    }
    return { reservationId: reservation.id, ticketIds: tickets };
  };

  return transaction ? run(transaction) : db.transaction(run);
}

/** Inserts a minimal valid audit entry and returns its id. */
export async function insertAuditEntry(db, overrides = {}) {
  const entry = {
    actorType: 'SYSTEM',
    actorId: null,
    action: 'TEST_ACTION',
    targetType: 'reservation',
    targetId: randomUUID(),
    outcome: 'SUCCESS',
    ...overrides,
  };
  const [row] = await rows(
    db,
    `INSERT INTO audit_log (actor_type, actor_id, action, target_type, target_id, outcome)
     VALUES (:actorType, :actorId, :action, :targetType, :targetId, :outcome) RETURNING id`,
    entry,
  );
  return row.id;
}
