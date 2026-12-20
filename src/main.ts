import { buildApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createPool } from './infrastructure/database/pool.js';
import { AuthService } from './modules/auth/application/auth.service.js';
import { Argon2PasswordHasher } from './modules/auth/application/password-hasher.js';
import { TokenService } from './modules/auth/application/token.service.js';
import { PgRefreshTokensRepository } from './modules/auth/persistence/pg-refresh-tokens.repository.js';
import { PgUsersRepository } from './modules/auth/persistence/pg-users.repository.js';
import { FeedsService } from './modules/feeds/application/feeds.service.js';
import { RulesService } from './modules/feeds/application/rules.service.js';
import { ImportRowsCache, RunQueue } from './modules/feeds/application/run-queue.js';
import { workerRunner } from './modules/feeds/engine/runner.js';
import { PgFeedsRepository } from './modules/feeds/persistence/pg-feeds.repository.js';

const config = loadConfig();
const pool = createPool(config.db);
const tokens = TokenService.fromConfig(config.jwt);

const feedsRepo = new PgFeedsRepository(pool);
const rowsCache = new ImportRowsCache(feedsRepo);
let log: { info(o: object, m: string): void; error(o: object, m: string): void } = console as never;
const queue = new RunQueue(feedsRepo, workerRunner, rowsCache, { info: (o, m) => log.info(o, m), error: (o, m) => log.error(o, m) });
const feeds = new FeedsService(feedsRepo, queue, rowsCache);

const app = await buildApp({
  tokens,
  auth: new AuthService(new PgUsersRepository(pool), new PgRefreshTokensRepository(pool), new Argon2PasswordHasher(), tokens, config),
  feeds,
  rules: new RulesService(feedsRepo, feeds, queue, workerRunner, rowsCache),
  readiness: async () => (await pool.query('SELECT 1')).rowCount === 1,
  logLevel: config.logLevel,
});
log = app.log;

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'Shutting down');
  const timer = setTimeout(() => process.exit(1), 10_000).unref();
  await app.close();
  await queue.stop();
  await pool.end();
  clearTimeout(timer);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.host, port: config.port });
await queue.start();
