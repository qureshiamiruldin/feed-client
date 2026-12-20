import type { PublicUser, UserRecord } from './user.js';

export interface NewUser {
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly company: string;
}

export interface UsersRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<PublicUser | null>;
  /** Creates the user, a workspace named after the company, and an owner membership, atomically. Throws AppError 409 on duplicate email. */
  createWithWorkspace(user: NewUser): Promise<PublicUser>;
  /** Counts a failure; locks the account (and resets the counter) once maxFailures is reached. */
  recordFailedLogin(id: string, maxFailures: number, lockMinutes: number): Promise<void>;
  recordSuccessfulLogin(id: string): Promise<void>;
}

export interface RefreshTokenRecord {
  readonly id: string;
  readonly userId: string;
  readonly familyId: string;
  readonly remember: boolean;
  readonly expiresAt: Date;
  readonly usedAt: Date | null;
  readonly revokedAt: Date | null;
}

export interface RefreshTokensRepository {
  insert(token: { id: string; userId: string; familyId: string; tokenHash: Buffer; remember: boolean; expiresAt: Date }): Promise<void>;
  findByHash(tokenHash: Buffer): Promise<RefreshTokenRecord | null>;
  /** Marks the token used if it is still unused and unrevoked; false if another request got there first. */
  markUsed(id: string): Promise<boolean>;
  revokeFamily(familyId: string, reason: string): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}
