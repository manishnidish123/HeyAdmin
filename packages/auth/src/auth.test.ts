import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { can, generateToken, hashPassword, hashToken, verifyPassword } from './index';
import { TokenCipher } from './token-crypto';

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
    expect(can('FIELD_AGENT', 'reports:view')).toBe(true);
  });
});

describe('TokenCipher', () => {
  const key = () => randomBytes(32);
  const tokens = { accessToken: 'at-secret-value', refreshToken: 'rt-secret-value' };

  it('round-trips and never stores plaintext', () => {
    const cipher = new TokenCipher([{ id: 'v1', key: key() }]);
    const sealed = cipher.sealTokens(tokens, 'cred:1');
    expect(cipher.openTokens(sealed, 'cred:1')).toEqual(tokens);
    for (const blob of [sealed.accessTokenEnc, sealed.refreshTokenEnc, sealed.dataKeyWrapped])
      expect(Buffer.from(blob).toString('utf8')).not.toContain('secret-value');
  });

  it('uses fresh randomness every time', () => {
    const cipher = new TokenCipher([{ id: 'v1', key: key() }]);
    const a = cipher.sealTokens(tokens, 'cred:1');
    const b = cipher.sealTokens(tokens, 'cred:1');
    expect(Buffer.from(a.accessTokenEnc).equals(b.accessTokenEnc)).toBe(false);
    expect(Buffer.from(a.dataKeyWrapped).equals(b.dataKeyWrapped)).toBe(false);
  });

  it('refuses ciphertext moved to another row (AAD mismatch) or tampered with', () => {
    const cipher = new TokenCipher([{ id: 'v1', key: key() }]);
    const sealed = cipher.sealTokens(tokens, 'cred:1');
    expect(() => cipher.openTokens(sealed, 'cred:2')).toThrow();
    const tampered = { ...sealed, accessTokenEnc: new Uint8Array(sealed.accessTokenEnc) };
    tampered.accessTokenEnc[tampered.accessTokenEnc.length - 1]! ^= 1;
    expect(() => cipher.openTokens(tampered, 'cred:1')).toThrow();
  });

  it('decrypts with an older key after rotation and flags it for re-sealing', () => {
    const k1 = { id: 'v1', key: key() };
    const old = new TokenCipher([k1]).sealTokens(tokens, 'cred:1');
    const rotated = new TokenCipher([{ id: 'v2', key: key() }, k1]);
    expect(rotated.openTokens(old, 'cred:1')).toEqual(tokens);
    expect(rotated.needsRotation(old)).toBe(true);
    expect(rotated.needsRotation(rotated.sealTokens(tokens, 'cred:1'))).toBe(false);
  });

  it('fails when the key is gone, and rejects bad key specs', () => {
    const sealed = new TokenCipher([{ id: 'v1', key: key() }]).sealTokens(tokens, 'cred:1');
    expect(() => new TokenCipher([{ id: 'v9', key: key() }]).openTokens(sealed, 'cred:1')).toThrow(
      /unknown encryption key/,
    );
    expect(() => TokenCipher.fromSpec('nocolon')).toThrow();
    expect(() => TokenCipher.fromSpec(`v1:${Buffer.alloc(8).toString('base64')}`)).toThrow(
      /32 bytes/,
    );
    expect(() => TokenCipher.fromSpec('')).toThrow();
    const ok = TokenCipher.fromSpec(
      `v1:${key().toString('base64')}, v0:${key().toString('base64')}`,
    );
    expect(ok.openTokens(ok.sealTokens(tokens, 'x'), 'x')).toEqual(tokens);
  });
});
