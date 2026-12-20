import type { Db } from '../../../infrastructure/database/pool.js';
import type { RefreshTokenRecord, RefreshTokensRepository } from '../domain/ports.js';

interface Row {
  id: string; user_id: string; family_id: string; remember: boolean;
  expires_at: Date; used_at: Date | null; revoked_at: Date | null;
}

export class PgRefreshTokensRepository implements RefreshTokensRepository {
  constructor(private readonly db: Db) {}

  async insert(t: { id: string; userId: string; familyId: string; tokenHash: Buffer; remember: boolean; expiresAt: Date }): Promise<void> {
    await this.db.query(
      'INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, remember, expires_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [t.id, t.userId, t.familyId, t.tokenHash, t.remember, t.expiresAt],
    );
  }

  async findByHash(tokenHash: Buffer): Promise<RefreshTokenRecord | null> {
    const { rows } = await this.db.query<Row>(
      'SELECT id, user_id, family_id, remember, expires_at, used_at, revoked_at FROM refresh_tokens WHERE token_hash = $1',
      [tokenHash],
    );
    const r = rows[0];
    return r
      ? { id: r.id, userId: r.user_id, familyId: r.family_id, remember: r.remember, expiresAt: r.expires_at, usedAt: r.used_at, revokedAt: r.revoked_at }
      : null;
  }

  async markUsed(id: string): Promise<boolean> {
    const { rowCount } = await this.db.query(
      'UPDATE refresh_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL',
      [id],
    );
    return rowCount === 1;
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    await this.db.query(
      'UPDATE refresh_tokens SET revoked_at = now(), revoke_reason = $2 WHERE family_id = $1 AND revoked_at IS NULL',
      [familyId, reason],
    );
  }
}
