/**
 * When a ticket was used at the entrance, and who checked it (requirements
 * FR-C1). A column and not a status, because the status of a ticket follows its
 * reservation (INV-4) and one reservation may arrive in parts.
 *
 * Only a ticket that was issued can be used. CANCELLED is allowed too: an event
 * may be called off after the first guests came in.
 */
export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE tickets
      ADD COLUMN checked_in_at timestamptz,
      ADD COLUMN checked_in_by uuid REFERENCES users (id) ON DELETE RESTRICT,
      ADD CONSTRAINT tickets_check_in_complete CHECK ((checked_in_at IS NULL) = (checked_in_by IS NULL)),
      ADD CONSTRAINT tickets_check_in_needs_issued_ticket
        CHECK (checked_in_at IS NULL OR reservation_status IN ('CONFIRMED', 'CANCELLED'))
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query('ALTER TABLE tickets DROP COLUMN checked_in_at, DROP COLUMN checked_in_by');
}
