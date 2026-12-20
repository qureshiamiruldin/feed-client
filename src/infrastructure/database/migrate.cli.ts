import { loadConfig } from '../../config/env.js';
import { migrateUp } from './migrations.js';
import { createPool } from './pool.js';

const pool = createPool(loadConfig().db);
try {
  const n = await migrateUp(pool, 'migrations');
  console.log(n ? `${n} migration(s) applied` : 'database is up to date');
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
