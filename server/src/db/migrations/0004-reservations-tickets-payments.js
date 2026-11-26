/**
 * Reservations, tickets (which double as the seat allocation) and payments
 * (architecture.md §3.2). This migration carries the concurrency invariants:
 *
 *  - INV-1  at most one live (HELD/VALID) ticket per seat  -> partial unique index
 *  - INV-2  tickets only reference seats/reservations of their own event -> composite FKs
 *  - INV-3  no duplicate ticket for (reservation, seat)    -> unique constraint
 *  - INV-4  ticket status mirrors reservation status       -> composite FK, ON UPDATE CASCADE
 *  - INV-7  a seat with tickets cannot be deleted          -> ON DELETE RESTRICT
 *
 * No triggers or stored functions are used. Each ticket repeats its
 * reservation's status in `reservation_status`, tied by a foreign key that
 * cascades: updating a reservation updates its tickets in the same statement,
 * and they cannot be set to anything else. `tickets.status` is computed from it
 * (CONFIRMED reads as VALID). Services therefore only ever update reservations.
 */
export async function up({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);

  await sql(`
    CREATE TABLE reservations (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
      event_id        uuid NOT NULL REFERENCES events (id) ON DELETE RESTRICT,
      status          text NOT NULL DEFAULT 'HELD'
                      CHECK (status IN ('HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED')),
      expires_at      timestamptz NOT NULL,
      total_cents     integer NOT NULL CHECK (total_cents >= 0),
      idempotency_key text,
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now(),
      confirmed_at    timestamptz,
      cancelled_at    timestamptz,
      cancelled_by    uuid REFERENCES users (id) ON DELETE RESTRICT,
      CONSTRAINT reservations_id_event_unique UNIQUE (id, event_id),
      CONSTRAINT reservations_id_user_unique UNIQUE (id, user_id),
      CONSTRAINT reservations_id_status_unique UNIQUE (id, status),
      CONSTRAINT reservations_idempotency_unique UNIQUE (user_id, idempotency_key),
      CONSTRAINT reservations_expires_after_creation CHECK (expires_at > created_at),
      CONSTRAINT reservations_confirmed_at_set CHECK (status <> 'CONFIRMED' OR confirmed_at IS NOT NULL),
      CONSTRAINT reservations_cancelled_at_set CHECK (status <> 'CANCELLED' OR cancelled_at IS NOT NULL)
    )
  `);
  await sql('CREATE INDEX reservations_user_status_idx ON reservations (user_id, status)');
  await sql('CREATE INDEX reservations_event_status_idx ON reservations (event_id, status)');
  // Sweeper: finds stale holds without scanning finished reservations.
  await sql(`CREATE INDEX reservations_held_expires_idx ON reservations (expires_at) WHERE status = 'HELD'`);

  await sql(`
    CREATE TABLE tickets (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reservation_id uuid NOT NULL,
      seat_id        uuid NOT NULL,
      event_id       uuid NOT NULL,
      owner_id       uuid NOT NULL,
      code           text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text, '-', ''),
      price_cents    integer NOT NULL CHECK (price_cents >= 0),
      -- Copy of reservations.status, maintained by the cascading FK below.
      reservation_status text NOT NULL DEFAULT 'HELD',
      status         text NOT NULL GENERATED ALWAYS AS (
                       CASE reservation_status WHEN 'CONFIRMED' THEN 'VALID' ELSE reservation_status END
                     ) STORED,
      created_at     timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT tickets_status_follows_reservation_fk
        FOREIGN KEY (reservation_id, reservation_status) REFERENCES reservations (id, status)
        ON UPDATE CASCADE ON DELETE RESTRICT,
      CONSTRAINT tickets_reservation_seat_unique UNIQUE (reservation_id, seat_id),
      CONSTRAINT tickets_seat_same_event_fk
        FOREIGN KEY (seat_id, event_id) REFERENCES seats (id, event_id) ON DELETE RESTRICT,
      CONSTRAINT tickets_reservation_same_event_fk
        FOREIGN KEY (reservation_id, event_id) REFERENCES reservations (id, event_id) ON DELETE RESTRICT,
      CONSTRAINT tickets_owner_is_reservation_user_fk
        FOREIGN KEY (reservation_id, owner_id) REFERENCES reservations (id, user_id) ON DELETE RESTRICT
    )
  `);
  // INV-1: the database itself refuses a second live allocation of a seat.
  await sql(`
    CREATE UNIQUE INDEX tickets_one_live_per_seat
      ON tickets (seat_id) WHERE status IN ('HELD', 'VALID')
  `);
  await sql('CREATE INDEX tickets_owner_status_idx ON tickets (owner_id, status)');
  await sql('CREATE INDEX tickets_reservation_idx ON tickets (reservation_id)');
  await sql('CREATE INDEX tickets_event_status_idx ON tickets (event_id, status)');

  await sql(`
    CREATE TABLE payments (
      id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reservation_id  uuid NOT NULL REFERENCES reservations (id) ON DELETE RESTRICT,
      provider        text NOT NULL CHECK (provider IN ('mock', 'stripe')),
      provider_ref    text,
      idempotency_key text NOT NULL UNIQUE,
      amount_cents    integer NOT NULL CHECK (amount_cents >= 0),
      status          text NOT NULL DEFAULT 'PENDING'
                      CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED')),
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now()
    )
  `);
  await sql('CREATE INDEX payments_reservation_idx ON payments (reservation_id)');
  // At most one successful charge per reservation (a refunded payment no longer counts).
  await sql(`
    CREATE UNIQUE INDEX payments_one_success_per_reservation
      ON payments (reservation_id) WHERE status = 'SUCCEEDED'
  `);
}

export async function down({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);
  await sql('DROP TABLE IF EXISTS payments');
  await sql('DROP TABLE IF EXISTS tickets');
  await sql('DROP TABLE IF EXISTS reservations');
}
