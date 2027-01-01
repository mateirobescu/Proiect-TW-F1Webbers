/**
 * What admins set for the whole site (requirements FR-M4). There is one row: its
 * id is fixed, and the API may change it but neither add nor delete rows.
 */
export async function up({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);
  const id = '5e771465-0000-4000-8000-000000000001';

  await sql(`
    CREATE TABLE settings (
      id                uuid PRIMARY KEY CHECK (id = '${id}'),
      registration_open boolean NOT NULL DEFAULT true,
      updated_at        timestamptz NOT NULL DEFAULT now()
    )
  `);
  await sql(`INSERT INTO settings (id) VALUES ('${id}')`);
  await sql('REVOKE INSERT, DELETE, TRUNCATE ON settings FROM app_runtime');
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query('DROP TABLE IF EXISTS settings');
}
