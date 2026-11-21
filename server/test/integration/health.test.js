import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSequelize } from '../../src/db/sequelize.js';
import { buildTestApp } from '../helpers/testApp.js';

let sequelize;
let app;

beforeAll(() => {
  // The API connects as the restricted runtime role, exactly as in production.
  sequelize = createSequelize(process.env.TEST_DATABASE_URL);
  ({ app } = buildTestApp({ sequelize }));
});

afterAll(async () => {
  await sequelize.close();
});

describe('database-backed skeleton', () => {
  it('health: reaches the real PostgreSQL test database', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up' });
  });

  it('migrations: the baseline ran and citext is available', async () => {
    const [meta] = await sequelize.query('SELECT name FROM "SequelizeMeta" ORDER BY name');
    expect(meta.map((row) => row.name)).toContain('0001-baseline.js');

    const [ext] = await sequelize.query("SELECT 1 FROM pg_extension WHERE extname = 'citext'");
    expect(ext).toHaveLength(1);
  });

  it('D5: the runtime role has no DDL rights (foundation for INV-5)', async () => {
    await expect(sequelize.query('CREATE TABLE should_not_exist (id int)')).rejects.toThrow(
      /permission denied/i,
    );
  });
});
