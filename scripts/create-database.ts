// Creates DB_NAME on the configured server if it does not exist (local development).
import pg from 'pg';
import { loadConfig } from '../src/config/env.js';

const { db } = loadConfig();
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(db.database)) throw new Error('DB_NAME must be a simple lower-case identifier');
const client = new pg.Client({ host: db.host, port: db.port, user: db.user, password: db.password, database: 'postgres', ssl: db.ssl });
await client.connect();
try {
  const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [db.database]);
  if (exists.rowCount) console.log(`database ${db.database} already exists`);
  else {
    await client.query(`CREATE DATABASE "${db.database}"`);
    console.log(`created database ${db.database}`);
  }
} finally {
  await client.end();
}
