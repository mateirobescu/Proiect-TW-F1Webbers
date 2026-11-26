import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEvent,
  createReservation,
  createSeats,
  createUser,
  exec,
  expectPgError,
  insertAuditEntry,
  openDatabase,
  rows,
} from '../helpers/db.js';

// SQLSTATE codes used below
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const RESTRICT_VIOLATION = '23001';
const CHECK_VIOLATION = '23514';
const INSUFFICIENT_PRIVILEGE = '42501';
const GENERATED_COLUMN = '428C9';

let db; // restricted runtime role, as the API connects

beforeAll(() => {
  db = openDatabase();
});

afterAll(async () => {
  await db.close();
});

/** Reservation status and the distinct statuses of its tickets. */
async function statuses(reservationId) {
  const [state] = await rows(
    db,
    `SELECT r.status AS reservation, array_agg(DISTINCT t.status) AS tickets
       FROM reservations r JOIN tickets t ON t.reservation_id = r.id
      WHERE r.id = :reservationId GROUP BY r.status`,
    { reservationId },
  );
  return state;
}

/** A published event with `seatCount` seats and one attendee. */
async function scenario(seatCount = 3) {
  const organizerId = await createUser(db, { role: 'ORGANIZER' });
  const eventId = await createEvent(db, organizerId);
  const seatIds = await createSeats(db, eventId, seatCount);
  const userId = await createUser(db);
  return { organizerId, eventId, seatIds, userId };
}

describe('accounts', () => {
  it('FR-A1: e-mail is unique ignoring case (citext)', async () => {
    const email = `${randomUUID()}@Example.test`;
    await exec(db, `INSERT INTO users (first_name, last_name, email, password_hash) VALUES ('A', 'B', :email, 'h')`, { email });
    await expectPgError(
      exec(db, `INSERT INTO users (first_name, last_name, email, password_hash) VALUES ('A', 'B', :email, 'h')`, {
        email: email.toLowerCase(),
      }),
      UNIQUE_VIOLATION,
    );
  });

  it('FR-A3: new accounts default to ATTENDEE and unknown roles are rejected', async () => {
    const [user] = await rows(
      db,
      `INSERT INTO users (first_name, last_name, email, password_hash) VALUES ('A', 'B', :email, 'h') RETURNING role, is_active`,
      { email: `${randomUUID()}@example.test` },
    );
    expect(user).toEqual({ role: 'ATTENDEE', is_active: true });

    await expectPgError(
      exec(db, `INSERT INTO users (first_name, last_name, email, password_hash, role) VALUES ('A', 'B', :email, 'h', 'SUPERUSER')`, {
        email: `${randomUUID()}@example.test`,
      }),
      CHECK_VIOLATION,
    );
  });

  it('FR-A2: session token hashes are unique and sessions must expire after creation', async () => {
    const userId = await createUser(db);
    const insert = (hash, interval) =>
      exec(
        db,
        `INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (:userId, :hash, now() + :interval::interval)`,
        { userId, hash, interval },
      );
    const hash = randomUUID();
    await insert(hash, '1 day');
    await expectPgError(insert(hash, '1 day'), UNIQUE_VIOLATION);
    await expectPgError(insert(randomUUID(), '-1 day'), CHECK_VIOLATION);
  });
});

describe('events and seats', () => {
  it('FR-E3: a non-draft event needs published_at and the layout must be a JSON object', async () => {
    const organizerId = await createUser(db, { role: 'ORGANIZER' });
    await expectPgError(
      exec(
        db,
        `INSERT INTO events (organizer_id, title, venue, starts_at, status, layout)
         VALUES (:organizerId, 'x', 'y', now(), 'PUBLISHED', '{}'::jsonb)`,
        { organizerId },
      ),
      CHECK_VIOLATION,
    );
    await expectPgError(
      exec(
        db,
        `INSERT INTO events (organizer_id, title, venue, starts_at, layout)
         VALUES (:organizerId, 'x', 'y', now(), '[]'::jsonb)`,
        { organizerId },
      ),
      CHECK_VIOLATION,
    );
  });

  it('seats: a position (section, row, number) exists once per event', async () => {
    const organizerId = await createUser(db, { role: 'ORGANIZER' });
    const eventId = await createEvent(db, organizerId);
    await createSeats(db, eventId, 2);
    await expectPgError(createSeats(db, eventId, 1), UNIQUE_VIOLATION);
  });
});

describe('CON invariants enforced by the database', () => {
  it('INV-1: a seat cannot have two live tickets (HELD or VALID)', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const other = await createUser(db);

    await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });
    await expectPgError(
      createReservation(db, { userId: other, eventId, seatIds: [seatIds[0], seatIds[1]] }),
      UNIQUE_VIOLATION,
    );

    // The failed attempt left nothing behind: seat 2 is still free.
    const [{ count }] = await rows(
      db,
      `SELECT count(*)::int AS count FROM tickets WHERE seat_id = :seatId`,
      { seatId: seatIds[1] },
    );
    expect(count).toBe(0);
  });

  it('INV-1: a confirmed (VALID) ticket also blocks the seat', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const other = await createUser(db);
    await createReservation(db, { userId, eventId, seatIds: [seatIds[0]], status: 'CONFIRMED' });
    await expectPgError(
      createReservation(db, { userId: other, eventId, seatIds: [seatIds[0]] }),
      UNIQUE_VIOLATION,
    );
  });

  it('INV-1: a seat is free again once its earlier reservation is EXPIRED or CANCELLED', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const other = await createUser(db);
    await createReservation(db, { userId, eventId, seatIds: [seatIds[0]], status: 'EXPIRED' });
    await createReservation(db, { userId, eventId, seatIds: [seatIds[1]], status: 'CANCELLED' });

    await createReservation(db, { userId: other, eventId, seatIds: [seatIds[0], seatIds[1]] });
  });

  it('INV-2: a ticket cannot reference a seat of another event', async () => {
    const a = await scenario();
    const b = await scenario();
    await expectPgError(
      createReservation(db, { userId: a.userId, eventId: a.eventId, seatIds: [b.seatIds[0]] }),
      FOREIGN_KEY_VIOLATION,
    );
  });

  it('INV-2: a ticket owner must be the reservation owner', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const stranger = await createUser(db);
    await expectPgError(
      db.transaction(async (t) => {
        const [reservation] = await rows(
          db,
          `INSERT INTO reservations (user_id, event_id, expires_at, total_cents)
           VALUES (:userId, :eventId, now() + interval '5 minutes', 5000) RETURNING id`,
          { userId, eventId },
          t,
        );
        await exec(
          db,
          `INSERT INTO tickets (reservation_id, seat_id, event_id, owner_id, price_cents)
           VALUES (:reservationId, :seatId, :eventId, :ownerId, 5000)`,
          { reservationId: reservation.id, seatId: seatIds[0], eventId, ownerId: stranger },
          t,
        );
      }),
      FOREIGN_KEY_VIOLATION,
    );
  });

  it('INV-3: a reservation cannot hold the same seat twice', async () => {
    const { eventId, seatIds, userId } = await scenario();
    await expectPgError(
      createReservation(db, { userId, eventId, seatIds: [seatIds[0], seatIds[0]] }),
      UNIQUE_VIOLATION,
    );
  });

  it('INV-4: updating a reservation updates all of its tickets', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const { reservationId } = await createReservation(db, { userId, eventId, seatIds: [seatIds[0], seatIds[1]] });
    expect(await statuses(reservationId)).toEqual({ reservation: 'HELD', tickets: ['HELD'] });

    await exec(
      db,
      `UPDATE reservations SET status = 'CONFIRMED', confirmed_at = now() WHERE id = :reservationId`,
      { reservationId },
    );
    expect(await statuses(reservationId)).toEqual({ reservation: 'CONFIRMED', tickets: ['VALID'] });

    await exec(
      db,
      `UPDATE reservations SET status = 'CANCELLED', cancelled_at = now() WHERE id = :reservationId`,
      { reservationId },
    );
    expect(await statuses(reservationId)).toEqual({ reservation: 'CANCELLED', tickets: ['CANCELLED'] });
  });

  it('INV-4: a ticket cannot be given a status of its own', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const { reservationId, ticketIds } = await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });
    // The copied status must match the reservation...
    await expectPgError(
      exec(db, `UPDATE tickets SET reservation_status = 'CANCELLED' WHERE id = :id`, { id: ticketIds[0] }),
      FOREIGN_KEY_VIOLATION,
    );
    // ...and the computed one cannot be written at all.
    await expectPgError(
      exec(db, `UPDATE tickets SET status = 'VALID' WHERE id = :id`, { id: ticketIds[0] }),
      GENERATED_COLUMN,
    );
    expect(await statuses(reservationId)).toEqual({ reservation: 'HELD', tickets: ['HELD'] });
  });

  it('INV-4: a new ticket must start in the status of its reservation', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const { reservationId } = await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });
    await expectPgError(
      exec(
        db,
        `INSERT INTO tickets (reservation_id, seat_id, event_id, owner_id, price_cents, reservation_status)
         VALUES (:reservationId, :seatId, :eventId, :userId, 5000, 'CONFIRMED')`,
        { reservationId, seatId: seatIds[1], eventId, userId },
      ),
      FOREIGN_KEY_VIOLATION,
    );
  });

  it('INV-4: expiring a reservation alone frees its seat for the next hold', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const other = await createUser(db);
    const { reservationId } = await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });

    await exec(db, `UPDATE reservations SET status = 'EXPIRED' WHERE id = :reservationId`, { reservationId });

    await createReservation(db, { userId: other, eventId, seatIds: [seatIds[0]] });
  });

  it('INV-4: timestamps must accompany CONFIRMED and CANCELLED', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const { reservationId } = await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });
    await expectPgError(
      exec(db, `UPDATE reservations SET status = 'CONFIRMED' WHERE id = :reservationId`, { reservationId }),
      CHECK_VIOLATION,
    );
    await expectPgError(
      exec(db, `UPDATE reservations SET status = 'CANCELLED' WHERE id = :reservationId`, { reservationId }),
      CHECK_VIOLATION,
    );
  });

  it('INV-7: a seat that has tickets cannot be deleted, nor can its event', async () => {
    const { eventId, seatIds, userId } = await scenario();
    await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });
    await expectPgError(
      exec(db, `DELETE FROM seats WHERE id = :id`, { id: seatIds[0] }),
      [FOREIGN_KEY_VIOLATION, RESTRICT_VIOLATION],
    );
    await expectPgError(
      exec(db, `DELETE FROM events WHERE id = :id`, { id: eventId }),
      [FOREIGN_KEY_VIOLATION, RESTRICT_VIOLATION],
    );
    // A seat nobody holds can still be removed.
    await exec(db, `DELETE FROM seats WHERE id = :id`, { id: seatIds[2] });
  });

  it('FR-R6: an idempotency key can be used once per user', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const insert = (key, seatId) =>
      db.transaction(async (t) => {
        const [reservation] = await rows(
          db,
          `INSERT INTO reservations (user_id, event_id, expires_at, total_cents, idempotency_key)
           VALUES (:userId, :eventId, now() + interval '5 minutes', 5000, :key) RETURNING id`,
          { userId, eventId, key },
          t,
        );
        await exec(
          db,
          `INSERT INTO tickets (reservation_id, seat_id, event_id, owner_id, price_cents)
           VALUES (:reservationId, :seatId, :eventId, :userId, 5000)`,
          { reservationId: reservation.id, seatId, eventId, userId },
          t,
        );
      });
    const key = randomUUID();
    await insert(key, seatIds[0]);
    await expectPgError(insert(key, seatIds[1]), UNIQUE_VIOLATION);
  });
});

describe('payments', () => {
  it('INV-3: a reservation has at most one SUCCEEDED payment, and idempotency keys are unique', async () => {
    const { eventId, seatIds, userId } = await scenario();
    const { reservationId } = await createReservation(db, { userId, eventId, seatIds: [seatIds[0]] });
    const pay = (status, key = randomUUID()) =>
      exec(
        db,
        `INSERT INTO payments (reservation_id, provider, idempotency_key, amount_cents, status)
         VALUES (:reservationId, 'mock', :key, 5000, :status)`,
        { reservationId, key, status },
      );

    await pay('FAILED');
    await pay('SUCCEEDED');
    await expectPgError(pay('SUCCEEDED'), UNIQUE_VIOLATION);

    const key = randomUUID();
    await pay('PENDING', key);
    await expectPgError(pay('PENDING', key), UNIQUE_VIOLATION);
  });
});

describe('AUD: the audit log is append-only (INV-5)', () => {
  it('the runtime role can append and read audit entries', async () => {
    const id = await insertAuditEntry(db);
    const [entry] = await rows(db, `SELECT action, outcome, details FROM audit_log WHERE id = :id`, { id });
    expect(entry).toEqual({ action: 'TEST_ACTION', outcome: 'SUCCESS', details: {} });
  });

  it('INV-5: the runtime role is refused UPDATE, DELETE and TRUNCATE by privileges', async () => {
    const id = await insertAuditEntry(db);
    await expectPgError(exec(db, `UPDATE audit_log SET outcome = 'FAILED' WHERE id = :id`, { id }), INSUFFICIENT_PRIVILEGE, /permission denied/);
    await expectPgError(exec(db, `DELETE FROM audit_log WHERE id = :id`, { id }), INSUFFICIENT_PRIVILEGE, /permission denied/);
    await expectPgError(exec(db, `TRUNCATE audit_log`), INSUFFICIENT_PRIVILEGE, /permission denied/);
  });

  it('FR-U2: entries need a valid actor, outcome and JSON-object details', async () => {
    await expectPgError(insertAuditEntry(db, { actorType: 'SYSTEM', actorId: randomUUID() }), CHECK_VIOLATION);
    await expectPgError(insertAuditEntry(db, { actorType: 'USER', actorId: null }), CHECK_VIOLATION);
    await expectPgError(insertAuditEntry(db, { outcome: 'MAYBE' }), CHECK_VIOLATION);
    await expectPgError(
      exec(
        db,
        `INSERT INTO audit_log (actor_type, action, target_type, target_id, outcome, details)
         VALUES ('SYSTEM', 'X', 'reservation', :id, 'SUCCESS', '[]'::jsonb)`,
        { id: randomUUID() },
      ),
      CHECK_VIOLATION,
    );
  });

  it('FR-U2: entry ids are monotonic and a user actor can be recorded', async () => {
    const userId = await createUser(db);
    const first = await insertAuditEntry(db, { actorType: 'USER', actorId: userId });
    const second = await insertAuditEntry(db, { actorType: 'USER', actorId: userId });
    expect(BigInt(second)).toBeGreaterThan(BigInt(first));
  });
});

describe('D5: runtime role boundaries', () => {
  it('the runtime role keeps DML rights on business tables but cannot alter the schema', async () => {
    const { eventId } = await scenario();
    await exec(db, `UPDATE events SET title = 'Renamed' WHERE id = :eventId`, { eventId });
    await expectPgError(exec(db, `DROP TABLE tickets`), INSUFFICIENT_PRIVILEGE);
    await expectPgError(exec(db, `ALTER TABLE tickets DROP CONSTRAINT tickets_reservation_seat_unique`), INSUFFICIENT_PRIVILEGE);
    await expectPgError(exec(db, `DROP INDEX tickets_one_live_per_seat`), INSUFFICIENT_PRIVILEGE);
  });
});
