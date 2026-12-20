import { hash, verify } from '@node-rs/argon2';
import type { PasswordHasher } from '../domain/ports.js';

/** Argon2id (OWASP: m=19 MiB, t=2, p=1 minimum; we use 19 MiB / t=2). */
export class Argon2PasswordHasher implements PasswordHasher {
  constructor(private readonly opts = { memoryCost: 19_456, timeCost: 2, parallelism: 1 }) {}

  hash(password: string): Promise<string> {
    return hash(password, { ...this.opts, algorithm: 2 /* Argon2id */ });
  }

  async verify(stored: string, password: string): Promise<boolean> {
    try {
      return await verify(stored, password);
    } catch {
      return false;
    }
  }
}
