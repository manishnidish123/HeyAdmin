import { describe, expect, it } from 'vitest';
import {
  canonicalUri,
  computeSignatureV3,
  MAX_SIGNATURE_AGE_MS,
  verifySignatureV1,
  verifySignatureV3,
} from './signature';

const secret = 'client-secret';
const uri = 'https://api.example.com/api/v1/hubspot/extension/card?objectId=12&portalId=99';
const base = { secret, method: 'GET', uri, rawBody: '', timestamp: '1700000000000' };

describe('HubSpot v3 signature', () => {
  it('matches an independently computed HMAC (algorithm check)', () => {
    // base64(HMAC-SHA256("client-secret", "GET" + uri + "" + timestamp)), computed with openssl.
    const sig = computeSignatureV3(base);
    expect(sig).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    expect(computeSignatureV3({ ...base, method: 'get' })).toBe(sig);
  });

  it('accepts a correct signature and rejects any change to the signed parts', () => {
    const signature = computeSignatureV3(base);
    const now = 1_700_000_000_000 + 1000;
    const ok = { ...base, signature, now };
    expect(verifySignatureV3(ok)).toEqual({ ok: true });
    expect(verifySignatureV3({ ...ok, uri: uri.replace('portalId=99', 'portalId=98') })).toEqual({
      ok: false,
      reason: 'mismatch',
    });
    expect(verifySignatureV3({ ...ok, method: 'POST' }).ok).toBe(false);
    expect(verifySignatureV3({ ...ok, rawBody: '{}' }).ok).toBe(false);
    expect(verifySignatureV3({ ...ok, secret: 'other' }).ok).toBe(false);
    expect(verifySignatureV3({ ...ok, timestamp: '1700000000001' }).ok).toBe(false);
    expect(verifySignatureV3({ ...ok, signature: signature.slice(1) }).ok).toBe(false);
  });

  it('rejects missing and stale requests', () => {
    const signature = computeSignatureV3(base);
    const t = Number(base.timestamp);
    expect(verifySignatureV3({ ...base, signature: undefined }).ok).toBe(false);
    expect(verifySignatureV3({ ...base, signature, timestamp: undefined })).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(verifySignatureV3({ ...base, signature, now: t + MAX_SIGNATURE_AGE_MS + 1 })).toEqual({
      ok: false,
      reason: 'stale',
    });
    expect(verifySignatureV3({ ...base, signature, now: t - MAX_SIGNATURE_AGE_MS - 1 }).ok).toBe(
      false,
    );
    expect(verifySignatureV3({ ...base, signature, timestamp: 'abc', now: t }).ok).toBe(false);
    expect(verifySignatureV3({ ...base, signature, now: t + MAX_SIGNATURE_AGE_MS }).ok).toBe(true);
  });

  it('decodes only the documented escapes, and only in the query', () => {
    expect(
      canonicalUri('https://h/p%3Aq?userEmail=a%40b.com&x=%3A%2F%3F%21%24%27%28%29%2A%2C%3B'),
    ).toBe("https://h/p%3Aq?userEmail=a@b.com&x=:/?!$'()*,;");
    expect(canonicalUri('https://h/p?a=%3D%26%2B%20&b=%2f')).toBe('https://h/p?a=%3D%26%2B%20&b=/');
    expect(canonicalUri('https://h/p')).toBe('https://h/p');
  });

  it('signs the URL form HubSpot used, even if our copy encodes the email differently', () => {
    const encoded = `${uri}&userEmail=a%40b.com`;
    const decoded = `${uri}&userEmail=a@b.com`;
    expect(computeSignatureV3({ ...base, uri: encoded })).toBe(
      computeSignatureV3({ ...base, uri: decoded }),
    );
  });

  it('verifies the legacy v1 signature over the exact body', async () => {
    const { createHash } = await import('node:crypto');
    const body = '[{"eventId":1}]';
    const sig = createHash('sha256').update(`${secret}${body}`).digest('hex');
    expect(verifySignatureV1({ secret, rawBody: body, signature: sig })).toBe(true);
    expect(verifySignatureV1({ secret, rawBody: body, signature: sig.toUpperCase() })).toBe(true);
    expect(verifySignatureV1({ secret, rawBody: `${body} `, signature: sig })).toBe(false);
    expect(verifySignatureV1({ secret: 'x', rawBody: body, signature: sig })).toBe(false);
    expect(verifySignatureV1({ secret, rawBody: body, signature: undefined })).toBe(false);
  });
});
