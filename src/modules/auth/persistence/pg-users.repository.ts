import type { Db } from '../../../infrastructure/database/pool.js';
import { inTransaction } from '../../../infrastructure/database/pool.js';
import { AppError } from '../../../common/errors.js';
import type { NewUser, UsersRepository } from '../domain/ports.js';
import type { PublicUser, UserRecord } from '../domain/user.js';

// company = the user's oldest workspace.
const SELECT_USER = `
  SELECT u.id, u.email, u.name, u.password_hash, u.failed_login_count, u.locked_until,
         COALESCE((SELECT w.name FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
                   WHERE m.user_id = u.id ORDER BY m.created_at, w.name LIMIT 1), '') AS company
  FROM users u`;

interface Row {
  id: string; email: string; name: string; password_hash: string;
  failed_login_count: number; locked_until: Date | null; company: string;
}

const toRecord = (r: Row): UserRecord => ({
  id: r.id, email: r.email, name: r.name, company: r.company,
  passwordHash: r.password_hash, failedLoginCount: r.failed_login_count, lockedUntil: r.locked_until,
});

export class PgUsersRepository implements UsersRepository {
  constructor(private readonly db: Db) {}

  async findByEmail(email: string): Promise<UserRecord | null> {
    const { rows } = await this.db.query<Row>(`${SELECT_USER} WHERE u.email = $1`, [email]);
    return rows[0] ? toRecord(rows[0]) : null;
  }

  async findById(id: string): Promise<PublicUser | null> {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
    const { rows } = await this.db.query<Row>(`${SELECT_USER} WHERE u.id = $1`, [id]);
    return rows[0] ? { id: rows[0].id, email: rows[0].email, name: rows[0].name, company: rows[0].company } : null;
  }

  async createWithWorkspace(user: NewUser): Promise<PublicUser> {
    try {
      return await inTransaction(this.db, async (tx) => {
        const u = await tx.query<{ id: string }>(
          'INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id',
          [user.email, user.name, user.passwordHash],
        );
        const userId = u.rows[0]!.id;
        const w = await tx.query<{ id: string }>('INSERT INTO workspaces (name) VALUES ($1) RETURNING id', [user.company]);
        await tx.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'client_admin')", [w.rows[0]!.id, userId]);
        return { id: userId, email: user.email, name: user.name, company: user.company };
      });
    } catch (error) {
      if ((error as { code?: string; constraint?: string }).code === '23505') {
        throw AppError.conflict('An account with this email already exists.');
      }
      throw error;
    }
  }

  async recordFailedLogin(id: string, maxFailures: number, lockMinutes: number): Promise<void> {
    await this.db.query(
      `UPDATE users SET
         locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END,
         failed_login_count = CASE WHEN failed_login_count + 1 >= $2 THEN 0 ELSE failed_login_count + 1 END,
         updated_at = now()
       WHERE id = $1`,
      [id, maxFailures, lockMinutes],
    );
  }

  async recordSuccessfulLogin(id: string): Promise<void> {
    await this.db.query(
      'UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = now(), updated_at = now() WHERE id = $1',
      [id],
    );
  }
}
