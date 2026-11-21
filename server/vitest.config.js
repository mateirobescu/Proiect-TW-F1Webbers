import { defineConfig } from 'vitest/config';
import { getTestEnv } from './test/helpers/env.js';

const env = getTestEnv();

export default defineConfig({
  test: {
    env,
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.js'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.js'],
          globalSetup: ['test/helpers/globalSetup.js'],
          // Tests share one database; files run one after another.
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: 'concurrency',
          include: ['test/concurrency/**/*.test.js'],
          globalSetup: ['test/helpers/globalSetup.js'],
          fileParallelism: false,
          // Same database: only after the integration tests, whose sweeps count every hold.
          sequence: { groupOrder: 2 },
          testTimeout: 60_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'audit',
          include: ['test/audit/**/*.test.js'],
          globalSetup: ['test/helpers/globalSetup.js'],
          fileParallelism: false,
          sequence: { groupOrder: 3 },
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      // Documented exclusions (docs/testing.md section 10): process bootstrap,
      // migration CLI and migration files (exercised by the integration setup).
      exclude: ['src/server.js', 'src/db/cli.js', 'src/cli/**', 'src/db/migrations/**'],
      reporter: ['text-summary', 'html', 'lcov'],
      thresholds: { statements: 70, branches: 60 },
    },
  },
});
