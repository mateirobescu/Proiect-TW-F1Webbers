/**
 * Accounts and sessions (architecture.md §3.2, requirements FR-A*).
 * The cookie holds a random token; only its hash is stored.
 */
export async function up({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);

  await sql(`
    CREATE TABLE users (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email         citext NOT NULL UNIQUE CHECK (length(email) <= 254),
      password_hash text   NOT NULL,
      role          text   NOT NULL DEFAULT 'ATTENDEE'
                    CHECK (role IN ('ATTENDEE', 'ORGANIZER', 'ADMIN')),
      is_active     boolean     NOT NULL DEFAULT true,
      created_at    timestamptz NOT NULL DEFAULT now()
    )
  `);

  await sql(`
    CREATE TABLE sessions (
      id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      revoked_at timestamptz,
      CONSTRAINT sessions_expires_after_creation CHECK (expires_at > created_at)
    )
  `);
  await sql('CREATE INDEX sessions_user_id_idx ON sessions (user_id)');
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query('DROP TABLE IF EXISTS sessions, users');
}
