// Migration CLI: node src/db/cli.js <up|down|status> [--test]
// Uses the OWNER connection (DATABASE_OWNER_URL, or TEST_DATABASE_OWNER_URL with --test).
import { createMigrator } from './migrate.js';
import { createSequelize } from './sequelize.js';

const [command = 'up', ...flags] = process.argv.slice(2);
const useTestDb = flags.includes('--test');
const urlVar = useTestDb ? 'TEST_DATABASE_OWNER_URL' : 'DATABASE_OWNER_URL';
const url = process.env[urlVar];

if (!url) {
  console.error(`${urlVar} is not set. Copy .env.example to .env first.`);
  process.exit(1);
}

const sequelize = createSequelize(url);
const migrator = createMigrator(sequelize);

try {
  if (command === 'up') {
    const done = await migrator.up();
    console.log(`Applied ${done.length} migration(s).`);
  } else if (command === 'down') {
    const done = await migrator.down();
    console.log(`Reverted ${done.length} migration(s).`);
  } else if (command === 'status') {
    const executed = await migrator.executed();
    const pending = await migrator.pending();
    console.log(`Executed: ${executed.map((m) => m.name).join(', ') || '-'}`);
    console.log(`Pending:  ${pending.map((m) => m.name).join(', ') || '-'}`);
  } else {
    console.error(`Unknown command "${command}". Use up, down or status.`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
