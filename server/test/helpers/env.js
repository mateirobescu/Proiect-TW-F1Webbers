import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Reads the repository `.env` (if present) and maps the TEST_* variables onto
 * the names the application expects. Real environment variables win over the
 * file, so CI can inject its own values.
 *
 * @returns {Record<string, string>} Environment for test workers.
 */
export function getTestEnv() {
  const fromFile = loadEnv('test', repoRoot, '');
  const pick = (name) => process.env[name] ?? fromFile[name];

  return {
    NODE_ENV: 'test',
    SESSION_SECRET: pick('SESSION_SECRET') ?? 'test-only-session-secret-0123456789',
    DATABASE_URL: pick('TEST_DATABASE_URL') ?? '',
    TEST_DATABASE_URL: pick('TEST_DATABASE_URL') ?? '',
    TEST_DATABASE_OWNER_URL: pick('TEST_DATABASE_OWNER_URL') ?? '',
    // `npm run test:stripe` only: the other tests must not need the internet.
    STRIPE_SECRET_KEY: process.env.TEST_STRIPE ? (pick('STRIPE_SECRET_KEY') ?? '') : '',
    // For tests that make a database of their own (load/database.js).
    DATABASE_OWNER_URL: pick('TEST_DATABASE_OWNER_URL') ?? '',
  };
}
