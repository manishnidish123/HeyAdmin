import { describe, expect, it } from 'vitest';
import { can, generateToken, hashPassword, hashToken, verifyPassword } from './index';

describe('password hashing', () => {
  it('verifies the right password and rejects the wrong one', async () => {
    const stored = await hashPassword('correct horse battery staple');
    expect(stored.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(stored, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(stored, 'wrong password here')).toBe(false);
  });

  it('salts: same password yields different hashes', async () => {
    expect(await hashPassword('same-password-123')).not.toBe(
      await hashPassword('same-password-123'),
    );
  });

  it('returns false for a malformed stored hash instead of throwing', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});

describe('tokens', () => {
  it('generates unique, url-safe 256-bit tokens', () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(a);
  });

  it('hashes deterministically and never equals the raw token', () => {
    const t = generateToken();
    expect(hashToken(t)).toBe(hashToken(t));
    expect(hashToken(t)).not.toBe(t);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('rbac', () => {
  it('lets company admins do everything', () => {
    expect(can('COMPANY_ADMIN', 'hubspot:manage')).toBe(true);
    expect(can('COMPANY_ADMIN', 'agents:write')).toBe(true);
  });

  it('keeps field agents away from admin actions', () => {
    for (const action of [
      'agents:write',
      'territories:write',
      'hubspot:manage',
      'onboarding:write',
      'reports:read',
    ] as const) {
      expect(can('FIELD_AGENT', action)).toBe(false);
    }
  });

  it('lets field agents capture customers and visits', () => {
    expect(can('FIELD_AGENT', 'leads:write')).toBe(true);
    expect(can('FIELD_AGENT', 'visits:write')).toBe(true);
  });
});
