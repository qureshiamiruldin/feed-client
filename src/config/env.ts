import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import Type, { type Static } from 'typebox';
import { Compile } from 'typebox/compile';

const EnvSchema = Type.Object({
  NODE_ENV: Type.Union([Type.Literal('development'), Type.Literal('test'), Type.Literal('production')]),
  HOST: Type.String({ default: '127.0.0.1' }),
  PORT: Type.Integer({ minimum: 1, maximum: 65535, default: 4000 }),
  LOG_LEVEL: Type.String({ default: 'info' }),

  DB_HOST: Type.String({ default: 'localhost' }),
  DB_PORT: Type.Integer({ minimum: 1, maximum: 65535, default: 5432 }),
  DB_NAME: Type.String({ minLength: 1 }),
  DB_USER: Type.String({ minLength: 1 }),
  DB_PASSWORD: Type.String({ minLength: 1 }),
  DB_SSL: Type.Boolean({ default: false }),
  DB_POOL_MAX: Type.Integer({ minimum: 1, maximum: 100, default: 10 }),

  /** RS256 signing key (PEM). Its public half is what the gateway's JWT_PUBLIC_KEY_PATH points at. */
  JWT_PRIVATE_KEY_PATH: Type.String({ minLength: 1 }),
  /** Optional `kid` header so keys can be rotated later. */
  JWT_KEY_ID: Type.Optional(Type.String({ minLength: 1 })),
  JWT_ISSUER: Type.String({ minLength: 1 }),
  JWT_AUDIENCE: Type.String({ minLength: 1 }),
  ACCESS_TOKEN_TTL_S: Type.Integer({ minimum: 60, maximum: 3600, default: 900 }),
  REFRESH_TOKEN_TTL_REMEMBER_DAYS: Type.Integer({ minimum: 1, maximum: 90, default: 30 }),
  REFRESH_TOKEN_TTL_SESSION_HOURS: Type.Integer({ minimum: 1, maximum: 72, default: 12 }),
  /** Failed logins before an account is locked for LOGIN_LOCK_MINUTES. */
  LOGIN_MAX_FAILURES: Type.Integer({ minimum: 3, maximum: 50, default: 5 }),
  LOGIN_LOCK_MINUTES: Type.Integer({ minimum: 1, maximum: 1440, default: 15 }),

  FEEDS_DATA_DIR: Type.String({ default: './data/feeds' }),
});
export type Env = Static<typeof EnvSchema>;

export interface AppConfig {
  readonly env: Env['NODE_ENV'];
  readonly host: string;
  readonly port: number;
  readonly logLevel: string;
  readonly db: { host: string; port: number; database: string; user: string; password: string; ssl: boolean; max: number };
  readonly jwt: {
    privateKeyPath: string;
    keyId?: string;
    issuer: string;
    audience: string;
    accessTtlS: number;
  };
  readonly refresh: { rememberDays: number; sessionHours: number };
  readonly login: { maxFailures: number; lockMinutes: number };
  readonly feedsDataDir: string;
}

/** process.env over an optional .env file; real environment variables win. */
export function readEnvironment(path = '.env'): Record<string, string | undefined> {
  if (!existsSync(path)) return { ...process.env };
  return { ...parseEnv(readFileSync(path, 'utf8')), ...process.env };
}

/** Validates settings; on failure lists offending variable names only (never values). */
export function loadConfig(raw: Record<string, string | undefined> = readEnvironment()): AppConfig {
  const v = Compile(EnvSchema);
  const present = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined && value !== ""));
  const candidate = v.Convert(v.Default(present));
  if (!v.Check(candidate)) {
    const names = new Set<string>();
    for (const e of v.Errors(candidate)) {
      const name = e.instancePath.replace(/^\//, '') || String((e.params as { requiredProperties?: string[] }).requiredProperties ?? '');
      names.add(name || 'unknown');
    }
    throw new Error(`Invalid configuration: ${[...names].join(', ')}`);
  }
  const e = candidate as Env;
  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    db: { host: e.DB_HOST, port: e.DB_PORT, database: e.DB_NAME, user: e.DB_USER, password: e.DB_PASSWORD, ssl: e.DB_SSL, max: e.DB_POOL_MAX },
    jwt: {
      privateKeyPath: e.JWT_PRIVATE_KEY_PATH,
      ...(e.JWT_KEY_ID ? { keyId: e.JWT_KEY_ID } : {}),
      issuer: e.JWT_ISSUER,
      audience: e.JWT_AUDIENCE,
      accessTtlS: e.ACCESS_TOKEN_TTL_S,
    },
    refresh: { rememberDays: e.REFRESH_TOKEN_TTL_REMEMBER_DAYS, sessionHours: e.REFRESH_TOKEN_TTL_SESSION_HOURS },
    login: { maxFailures: e.LOGIN_MAX_FAILURES, lockMinutes: e.LOGIN_LOCK_MINUTES },
    feedsDataDir: e.FEEDS_DATA_DIR,
  };
}
