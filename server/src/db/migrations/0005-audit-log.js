/**
 * Append-only audit log (architecture.md §3.2, requirements FR-U1..U6, INV-5).
 *
 * Immutability is enforced two ways:
 *  1. no code path updates or deletes rows;
 *  2. the runtime role, which the API connects as, is not granted UPDATE,
 *     DELETE or TRUNCATE, so the database refuses them.
 *
 * The table deliberately has no foreign keys: the log must outlive, and never
 * constrain, the rows it describes (for example a deleted draft event).
 * The owner role and superusers can still change rows; that limit is
 * documented in the AUD ADR.
 */
export async function up({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);

  await sql(`
    CREATE TABLE audit_log (
      id             bigserial PRIMARY KEY,
      occurred_at    timestamptz NOT NULL DEFAULT now(),
      actor_type     text NOT NULL CHECK (actor_type IN ('USER', 'SYSTEM')),
      actor_id       uuid,
      action         text NOT NULL CHECK (length(action) BETWEEN 1 AND 80),
      target_type    text NOT NULL CHECK (length(target_type) BETWEEN 1 AND 40),
      target_id      uuid NOT NULL,
      event_id       uuid,
      reservation_id uuid,
      outcome        text NOT NULL CHECK (outcome IN ('SUCCESS', 'REJECTED', 'FAILED')),
      reason         text,
      request_id     text,
      details        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
      CONSTRAINT audit_log_actor_matches_type CHECK (
        (actor_type = 'SYSTEM' AND actor_id IS NULL) OR
        (actor_type = 'USER' AND actor_id IS NOT NULL)
      )
    )
  `);
  await sql('CREATE INDEX audit_log_target_idx ON audit_log (target_type, target_id, id)');
  await sql('CREATE INDEX audit_log_reservation_idx ON audit_log (reservation_id, id)');
  await sql('CREATE INDEX audit_log_event_idx ON audit_log (event_id, id)');
  await sql('CREATE INDEX audit_log_actor_idx ON audit_log (actor_id, id)');
  await sql('CREATE INDEX audit_log_occurred_at_idx ON audit_log (occurred_at)');

  // Default privileges (docker/initdb) grant DML to the runtime role on new
  // tables; take back everything except INSERT and SELECT for the audit log.
  // The role must exist: failing loudly beats a silently writable audit log.
  await sql('REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_runtime');
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query('DROP TABLE IF EXISTS audit_log');
}
