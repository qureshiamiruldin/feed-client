// Development seed: the Lenora Diamonds workspace, its Google Shopping UK feed (CSV imported into the
// database, checks and rules from spec.json published as version 1), a first queued run, and the demo
// user the portal's login page hints at. Idempotent. Refuses to run in production.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Argon2PasswordHasher } from '../src/modules/auth/application/password-hasher.js';
import { loadConfig, readEnvironment } from '../src/config/env.js';
import { createPool, inTransaction } from '../src/infrastructure/database/pool.js';
import { decodeText, parseTable } from '../src/modules/feeds/engine/csv.js';
import type { FeedSpec } from '../src/modules/feeds/engine/types.js';
import { normalizeRules } from '../src/modules/feeds/engine/validate.js';

const FEED = 'feed_lenora_gs_uk';
const config = loadConfig();
if (config.env === 'production') throw new Error('seed:dev must not run in production');
const env = readEnvironment();
const email = (env['DEMO_EMAIL'] ?? 'demo@rulecraft.app').toLowerCase();
const password = env['DEMO_PASSWORD'] ?? 'Demo1234!';

const dir = join(config.feedsDataDir, FEED);
const bytes = readFileSync(join(dir, 'products.csv'));
const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8')) as FeedSpec;
const { columns, rows } = parseTable(decodeText(bytes));
// Stable rule ids so the editor can track them.
const rules = normalizeRules(spec.rules.map((r, i) => ({ ...r, id: r.id ?? `r_lenora_${String(i + 1).padStart(2, '0')}` })));

const pool = createPool(config.db);
try {
  const hash = await new Argon2PasswordHasher().hash(password);
  await inTransaction(pool, async (tx) => {
    const ws =
      (await tx.query<{ id: string }>("SELECT id FROM workspaces WHERE name = 'Lenora Diamonds' ORDER BY created_at LIMIT 1")).rows[0] ??
      (await tx.query<{ id: string }>("INSERT INTO workspaces (name) VALUES ('Lenora Diamonds') RETURNING id")).rows[0]!;
    const user = (
      await tx.query<{ id: string }>(
        `INSERT INTO users (email, name, password_hash) VALUES ($1, 'Demo User', $2)
         ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, failed_login_count = 0, locked_until = NULL
         RETURNING id`,
        [email, hash],
      )
    ).rows[0]!;
    await tx.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'client_admin') ON CONFLICT DO NOTHING", [ws.id, user.id]);
    await tx.query(
      `INSERT INTO feeds (id, workspace_id, name, channel, country, created_by)
       VALUES ($1, $2, 'Google Shopping · UK', 'google_shopping', 'GB', $3)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
      [FEED, ws.id, user.id],
    );
    await tx.query("UPDATE feeds SET checks = $2 WHERE id = $1 AND checks = '[]'::jsonb", [FEED, JSON.stringify(spec.checks)]);

    const hasImport = (await tx.query('SELECT 1 FROM feed_imports WHERE feed_id = $1', [FEED])).rowCount;
    if (!hasImport) {
      const imp = await tx.query<{ id: string }>(
        `INSERT INTO feed_imports (feed_id, filename, columns, row_count, size_bytes, created_by)
         VALUES ($1, 'products_2026-12-01_17-11-04.csv', $2, $3, $4, $5) RETURNING id`,
        [FEED, columns, rows.length, bytes.length, user.id],
      );
      await tx.query('INSERT INTO feed_import_rows (import_id, rows) VALUES ($1, $2)', [imp.rows[0]!.id, JSON.stringify(rows)]);
    }
    const hasVersion = (await tx.query('SELECT 1 FROM rule_versions WHERE feed_id = $1', [FEED])).rowCount;
    if (!hasVersion) {
      await tx.query(
        "INSERT INTO rule_versions (feed_id, version, rules, lookups, note, published_by) VALUES ($1, 1, $2, $3, 'Rules from the Lenora feed review', $4)",
        [FEED, JSON.stringify(rules), JSON.stringify(spec.lookups), user.id],
      );
      await tx.query('UPDATE feeds SET draft_rules = $2, draft_lookups = $3, draft_updated_at = now() WHERE id = $1', [FEED, JSON.stringify(rules), JSON.stringify(spec.lookups)]);
    }
    const hasRun = (await tx.query("SELECT 1 FROM runs WHERE feed_id = $1 AND status IN ('queued', 'running', 'done')", [FEED])).rowCount;
    if (!hasRun) {
      await tx.query(
        `INSERT INTO runs (feed_id, import_id, rule_version, status, trigger, created_by)
         SELECT $1, (SELECT id FROM feed_imports WHERE feed_id = $1 ORDER BY created_at DESC LIMIT 1),
                (SELECT MAX(version) FROM rule_versions WHERE feed_id = $1), 'queued', 'seed', $2`,
        [FEED, user.id],
      );
    }
  });
  console.log(`seeded Lenora Diamonds: feed ${FEED} (${rows.length} rows, ${rules.length} rules as version 1), demo user ${email}`);
  console.log('the first run starts when the server starts');
} finally {
  await pool.end();
}
