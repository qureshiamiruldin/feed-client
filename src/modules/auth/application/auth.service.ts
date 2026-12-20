import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AppConfig } from '../../../config/env.js';
import { AppError } from '../../../common/errors.js';
import type { PasswordHasher, RefreshTokensRepository, UsersRepository } from '../domain/ports.js';
import { isValidEmail, normalizeEmail, passwordProblems, toPublicUser, type PublicUser } from '../domain/user.js';
import type { TokenService } from './token.service.js';

export interface Session {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  /** Access token lifetime in seconds. */
  readonly expiresIn: number;
  readonly refreshToken: string;
  readonly refreshExpiresAt: string;
}

export interface AuthResult {
  readonly user: PublicUser;
  readonly session: Session;
}

const INVALID_LOGIN = 'Incorrect email or password.';
const SESSION_EXPIRED = 'Your session has expired. Please log in again.';

const REUSE_GRACE_MS = 10_000;

const sha256 = (token: string) => createHash('sha256').update(token).digest();

export class AuthService {
  /** Verified against when the email is unknown, so both paths take about the same time. */
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly users: UsersRepository,
    private readonly refreshTokens: RefreshTokensRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly cfg: Pick<AppConfig, 'refresh' | 'login'>,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async signup(input: { name: string; email: string; company: string; password: string; remember?: boolean }): Promise<AuthResult> {
    const email = normalizeEmail(input.email);
    const name = input.name.trim();
    const company = input.company.trim();
    const details = [
      ...(isValidEmail(email) ? [] : [{ path: '/email', message: 'must be a valid email address' }]),
      ...(name ? [] : [{ path: '/name', message: 'is required' }]),
      ...(company ? [] : [{ path: '/company', message: 'is required' }]),
      ...passwordProblems(input.password).map((message) => ({ path: '/password', message })),
    ];
    if (details.length) throw AppError.unprocessable('Please check the highlighted fields.', details);

    const user = await this.users.createWithWorkspace({ email, name, company, passwordHash: await this.hasher.hash(input.password) });
    return { user, session: await this.startSession(user.id, input.remember ?? false) };
  }

  async login(input: { email: string; password: string; remember?: boolean }): Promise<AuthResult> {
    const record = await this.users.findByEmail(normalizeEmail(input.email));
    if (!record) {
      this.dummyHash ??= this.hasher.hash(randomBytes(16).toString('hex'));
      await this.hasher.verify(await this.dummyHash, input.password);
      throw AppError.unauthorized(INVALID_LOGIN);
    }
    if (record.lockedUntil && record.lockedUntil > this.now()) {
      throw AppError.tooManyRequests('Too many failed attempts. Try again in a few minutes.');
    }
    if (!(await this.hasher.verify(record.passwordHash, input.password))) {
      await this.users.recordFailedLogin(record.id, this.cfg.login.maxFailures, this.cfg.login.lockMinutes);
      throw AppError.unauthorized(INVALID_LOGIN);
    }
    await this.users.recordSuccessfulLogin(record.id);
    return { user: toPublicUser(record), session: await this.startSession(record.id, input.remember ?? false) };
  }

  /** Rotates the refresh token. Reusing an old one revokes the whole family (likely theft). */
  async refresh(refreshToken: string): Promise<AuthResult> {
    const stored = await this.refreshTokens.findByHash(sha256(refreshToken));
    if (!stored) throw AppError.unauthorized(SESSION_EXPIRED);
    // Another tab may have rotated this token a moment ago: refuse, but don't treat it as theft.
    if (stored.usedAt && !stored.revokedAt && this.now().getTime() - stored.usedAt.getTime() < REUSE_GRACE_MS) {
      throw AppError.unauthorized(SESSION_EXPIRED);
    }
    if (stored.usedAt || stored.revokedAt) {
      await this.refreshTokens.revokeFamily(stored.familyId, stored.revokedAt ? 'revoked_token_reused' : 'refresh_token_reused');
      throw AppError.unauthorized(SESSION_EXPIRED);
    }
    if (stored.expiresAt <= this.now()) throw AppError.unauthorized(SESSION_EXPIRED);
    if (!(await this.refreshTokens.markUsed(stored.id))) {
      await this.refreshTokens.revokeFamily(stored.familyId, 'refresh_token_race');
      throw AppError.unauthorized(SESSION_EXPIRED);
    }
    const user = await this.users.findById(stored.userId);
    if (!user) throw AppError.unauthorized(SESSION_EXPIRED);
    return { user, session: await this.startSession(user.id, stored.remember, stored.familyId) };
  }

  /** Ends the session family of this refresh token. Unknown tokens are ignored (idempotent). */
  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    const stored = await this.refreshTokens.findByHash(sha256(refreshToken));
    if (stored) await this.refreshTokens.revokeFamily(stored.familyId, 'logout');
  }

  async me(userId: string): Promise<PublicUser | null> {
    return this.users.findById(userId);
  }

  private async startSession(userId: string, remember: boolean, familyId: string = randomUUID()): Promise<Session> {
    const refreshToken = randomBytes(32).toString('base64url');
    const ttlMs = remember ? this.cfg.refresh.rememberDays * 86_400_000 : this.cfg.refresh.sessionHours * 3_600_000;
    const expiresAt = new Date(this.now().getTime() + ttlMs);
    await this.refreshTokens.insert({ id: randomUUID(), userId, familyId, tokenHash: sha256(refreshToken), remember, expiresAt });
    return {
      accessToken: await this.tokens.issueAccessToken(userId),
      tokenType: 'Bearer',
      expiresIn: this.tokens.accessTtlS,
      refreshToken,
      refreshExpiresAt: expiresAt.toISOString(),
    };
  }
}
