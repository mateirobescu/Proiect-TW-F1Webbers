/**
 * Baseline: extensions the schema will rely on.
 * `citext` gives case-insensitive unique e-mail addresses.
 */
export async function up({ context: queryInterface }) {
  await queryInterface.sequelize.query('CREATE EXTENSION IF NOT EXISTS citext');
}

export async function down() {
  // Extensions are left in place on purpose.
}
