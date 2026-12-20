import pg from 'pg';
import { loadConfig, readEnvironment } from '../src/config/env.js';
import { migrateUp } from '../src/infrastructure/database/migrations.js';
import { createPool } from '../src/infrastructure/database/pool.js';

/** A throwaway database "<DB_NAME>_test", rebuilt from the migrations for each test file run. */
export async function freshTestDatabase(): Promise<pg.Pool> {
  const env = readEnvironment();
  const base = loadConfig({ ...env, JWT_PRIVATE_KEY_PATH: env['JWT_PRIVATE_KEY_PATH'] ?? 'x', NODE_ENV: 'test' }).db;
  const database = `${base.database}_test`;
  if (!/^[a-z_][a-z0-9_]*_test$/.test(database)) throw new Error('unsafe test database name');
  const admin = new pg.Client({ host: base.host, port: base.port, user: base.user, password: base.password, database: 'postgres', ssl: base.ssl });
  await admin.connect();
  try {
    if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [database])).rowCount) {
      await admin.query(`CREATE DATABASE "${database}"`);
    }
  } finally {
    await admin.end();
  }
  const pool = createPool({ ...base, database });
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrateUp(pool, 'migrations', () => undefined);
  return pool;
}
