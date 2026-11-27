/**
 * First and last names (requirements FR-A1). Accounts created before this
 * migration get the part of their e-mail before `@` and a dash, so the columns
 * can be mandatory from now on.
 */
export async function up({ context: queryInterface }) {
  const sql = (text) => queryInterface.sequelize.query(text);

  await sql('ALTER TABLE users ADD COLUMN first_name text, ADD COLUMN last_name text');
  await sql(`UPDATE users SET first_name = left(split_part(email::text, '@', 1), 60), last_name = '-'`);
  await sql(`
    ALTER TABLE users
      ALTER COLUMN first_name SET NOT NULL,
      ALTER COLUMN last_name SET NOT NULL,
      ADD CONSTRAINT users_first_name_length CHECK (length(first_name) BETWEEN 1 AND 60),
      ADD CONSTRAINT users_last_name_length CHECK (length(last_name) BETWEEN 1 AND 60)
  `);
}

export async function down({ context: queryInterface }) {
  await queryInterface.sequelize.query('ALTER TABLE users DROP COLUMN first_name, DROP COLUMN last_name');
}
