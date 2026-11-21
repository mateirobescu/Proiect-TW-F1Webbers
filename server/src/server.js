// Process entry point: configuration, database, HTTP server, graceful shutdown.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config/index.js';
import { createSequelize } from './db/sequelize.js';
import { SystemClock } from './domain/clock.js';
import { startSweeper } from './jobs/sweeper.js';
import { createServices } from './services/index.js';

const config = loadConfig();
const sequelize = createSequelize(config.databaseUrl, { poolMax: config.dbPoolMax });

await sequelize.authenticate();

const clientDistDir =
  config.env === 'production'
    ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist')
    : undefined;

const clock = new SystemClock();
const services = createServices({ sequelize, clock, config });
const app = createApp({ config, sequelize, clock, services, clientDistDir });
const server = app.listen(config.port, () => {
  console.log(`API listening on http://localhost:${config.port} (${config.env})`);
});

const stopSweeper = startSweeper({
  sweep: () => services.reservations.sweep(),
  intervalSeconds: config.sweepIntervalSeconds,
  logger: console,
});

async function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  server.close(async () => {
    await stopSweeper();
    await sequelize.close();
    process.exit(0);
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
