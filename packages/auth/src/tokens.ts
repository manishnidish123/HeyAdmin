import { createHash, randomBytes } from 'node:crypto';

/** 256-bit random token, URL-safe. This raw value goes to the user (cookie or email link). */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * SHA-256 of a token. Only the hash is stored, so a database leak does not yield usable
 * sessions or reset links. A fast hash is appropriate because the input is 256 bits of entropy.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
