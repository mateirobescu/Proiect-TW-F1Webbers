// Compares the audit log with the stored data: npm run audit:check
// Ends with exit code 1 if they disagree. It only reads.
import { loadConfig } from '../config/index.js';
import { createSequelize } from '../db/sequelize.js';
import { checkAudit } from '../services/auditCheck.js';

const SHOWN = 20;
const number = (n) => n.toLocaleString('en-GB');

const sequelize = createSequelize(loadConfig().databaseUrl, { poolMax: 1 });
try {
  const { checked, problems } = await checkAudit(sequelize);
  console.log(
    `Replayed ${number(checked.entries)} audit entries: ${number(checked.reservation)} reservations, ` +
      `${number(checked.event)} events, ${number(checked.user)} accounts.`,
  );
  if (problems.length === 0) {
    console.log('The log and the stored data agree.');
  } else {
    console.error(`They disagree in ${number(problems.length)} places:`);
    for (const { kind, id, problem } of problems.slice(0, SHOWN)) console.error(`  ${kind} ${id}: ${problem}`);
    if (problems.length > SHOWN) console.error(`  and ${number(problems.length - SHOWN)} more`);
    process.exitCode = 1;
  }
} finally {
  await sequelize.close();
}
