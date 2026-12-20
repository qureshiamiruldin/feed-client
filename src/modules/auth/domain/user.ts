/** What the portal sees. `company` is the name of the user's first workspace. */
export interface PublicUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly company: string;
}

export interface UserRecord extends PublicUser {
  readonly passwordHash: string;
  readonly failedLoginCount: number;
  readonly lockedUntil: Date | null;
}

export const toPublicUser = (u: PublicUser): PublicUser => ({ id: u.id, name: u.name, email: u.email, company: u.company });

/** Trim + lower-case. Addresses are compared case-insensitively. */
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const isValidEmail = (email: string) => email.length <= 254 && EMAIL.test(email);

/** Same rules as the portal's signup checklist: 8+ chars, a number, an upper-case letter. */
export function passwordProblems(password: string): string[] {
  const problems: string[] = [];
  if (password.length < 8) problems.push('must be at least 8 characters');
  if (password.length > 128) problems.push('must be at most 128 characters');
  if (!/\d/.test(password)) problems.push('must contain a number');
  if (!/[A-Z]/.test(password)) problems.push('must contain an upper-case letter');
  return problems;
}
