/**
 * Events and their materialized seats (architecture.md §3.2, requirements §4.2, §4.9).
 * `seats` rows are created from the layout when an event is published.
 */
export async function up({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);

  await sql(`
    CREATE TABLE events (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organizer_id   uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
      title          text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
      description    text NOT NULL DEFAULT '',
      venue          text NOT NULL CHECK (length(venue) BETWEEN 1 AND 200),
      starts_at      timestamptz NOT NULL,
      status         text NOT NULL DEFAULT 'DRAFT'
                     CHECK (status IN ('DRAFT', 'PUBLISHED', 'CLOSED', 'CANCELLED')),
      layout         jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
      layout_version integer NOT NULL DEFAULT 1 CHECK (layout_version >= 1),
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      published_at   timestamptz,
      CONSTRAINT events_published_at_unless_draft
        CHECK (status = 'DRAFT' OR published_at IS NOT NULL)
    )
  `);
  await sql('CREATE INDEX events_status_starts_at_idx ON events (status, starts_at)');
  await sql('CREATE INDEX events_organizer_id_idx ON events (organizer_id)');

  // The (id, event_id) key is the target of composite foreign keys, so a
  // reservation can only ever hold seats of its own event (INV-2).
  await sql(`
    CREATE TABLE seats (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id    uuid NOT NULL REFERENCES events (id) ON DELETE CASCADE,
      section_id  text NOT NULL,
      row_label   text NOT NULL DEFAULT '',
      seat_number integer NOT NULL CHECK (seat_number >= 1),
      price_cents integer NOT NULL CHECK (price_cents >= 0),
      CONSTRAINT seats_position_unique UNIQUE (event_id, section_id, row_label, seat_number),
      CONSTRAINT seats_id_event_unique UNIQUE (id, event_id)
    )
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query('DROP TABLE IF EXISTS seats, events');
}
