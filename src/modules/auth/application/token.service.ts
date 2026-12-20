import { createPrivateKey, createPublicKey, randomUUID, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { errors, jwtVerify, SignJWT } from 'jose';
import type { AppConfig } from '../../../config/env.js';

/** Scopes every portal user gets for now. Gateway routes can require them (requiredScopes). */
export const PORTAL_SCOPES = ['portal', 'feeds:read'] as const;

export interface AccessClaims {
  readonly userId: string;
  readonly scopes: ReadonlySet<string>;
}

/**
 * Issues and verifies RS256 access tokens. The gateway verifies the same tokens with the
 * public half of this key (its JWT_PUBLIC_KEY_PATH), so iss/aud must match its JWT_ISSUER/JWT_AUDIENCE.
 */
export class TokenService {
  private readonly publicKey: KeyObject;

  constructor(
    private readonly privateKey: KeyObject,
    private readonly cfg: AppConfig['jwt'],
  ) {
    if (privateKey.type !== 'private' || privateKey.asymmetricKeyType !== 'rsa') {
      throw new Error('JWT_PRIVATE_KEY_PATH must be an RSA private key');
    }
    this.publicKey = createPublicKey(privateKey);
  }

  static fromConfig(cfg: AppConfig['jwt']): TokenService {
    let key: KeyObject;
    try {
      key = createPrivateKey(readFileSync(cfg.privateKeyPath, 'utf8'));
    } catch {
      throw new Error('Cannot load the JWT private key from JWT_PRIVATE_KEY_PATH');
    }
    return new TokenService(key, cfg);
  }

  get accessTtlS(): number {
    return this.cfg.accessTtlS;
  }

  async issueAccessToken(userId: string): Promise<string> {
    return new SignJWT({ scope: PORTAL_SCOPES.join(' ') })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', ...(this.cfg.keyId ? { kid: this.cfg.keyId } : {}) })
      .setSubject(userId)
      .setIssuer(this.cfg.issuer)
      .setAudience(this.cfg.audience)
      .setIssuedAt()
      .setExpirationTime(`${this.cfg.accessTtlS}s`)
      .setJti(randomUUID())
      .sign(this.privateKey);
  }

  /** Returns null for any invalid, expired or foreign token. */
  async verifyAccessToken(token: string): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        algorithms: ['RS256'],
        issuer: this.cfg.issuer,
        audience: this.cfg.audience,
        clockTolerance: 30,
        requiredClaims: ['exp', 'sub'],
      });
      const scopes = typeof payload['scope'] === 'string' ? payload['scope'].split(' ').filter(Boolean) : [];
      return { userId: payload.sub as string, scopes: new Set(scopes) };
    } catch (error) {
      if (error instanceof errors.JOSEError) return null;
      throw error;
    }
  }
}
