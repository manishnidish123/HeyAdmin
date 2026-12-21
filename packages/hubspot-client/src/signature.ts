import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** HubSpot rejects requests older than this; so do we. */
export const MAX_SIGNATURE_AGE_MS = 5 * 60 * 1000;

/**
 * Only these twelve percent-escapes in the query string are decoded before signing (per HubSpot's
 * request-validation docs). `%3D`, `%26`, `%2B`, `%20` etc. stay encoded.
 */
const DECODED_IN_QUERY: Record<string, string> = {
  '%3A': ':',
  '%2F': '/',
  '%3F': '?',
  '%40': '@',
  '%21': '!',
  '%24': '$',
  '%27': "'",
  '%28': '(',
  '%29': ')',
  '%2A': '*',
  '%2C': ',',
  '%3B': ';',
};

/** Normalises a full request URL the way HubSpot did when it signed it. */
export function canonicalUri(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) return url;
  const query = url.slice(q + 1).replace(/%(?:3A|2F|3F|40|21|24|27|28|29|2A|2C|3B)/gi, (m) => {
    return DECODED_IN_QUERY[m.toUpperCase()] ?? m;
  });
  return `${url.slice(0, q + 1)}${query}`;
}

/** base64(HMAC-SHA256(secret, method + uri + body + timestamp)). */
export function computeSignatureV3(input: {
  secret: string;
  method: string;
  /** Full URL as HubSpot called it: scheme, host, path and query. */
  uri: string;
  rawBody: Uint8Array | string;
  timestamp: string;
}): string {
  const body = typeof input.rawBody === 'string' ? input.rawBody : Buffer.from(input.rawBody);
  return createHmac('sha256', input.secret)
    .update(input.method.toUpperCase())
    .update(canonicalUri(input.uri))
    .update(body)
    .update(input.timestamp)
    .digest('base64');
}

export type SignatureCheck = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'mismatch' };

/** Verifies HubSpot's v3 signature over the exact bytes received. Constant-time comparison. */
export function verifySignatureV3(input: {
  secret: string;
  method: string;
  uri: string;
  rawBody: Uint8Array | string;
  timestamp: string | undefined;
  signature: string | undefined;
  now?: number;
}): SignatureCheck {
  if (!input.signature || !input.timestamp) return { ok: false, reason: 'missing' };
  const sentAt = Number(input.timestamp);
  const now = input.now ?? Date.now();
  if (!Number.isFinite(sentAt) || Math.abs(now - sentAt) > MAX_SIGNATURE_AGE_MS)
    return { ok: false, reason: 'stale' };
  const expected = Buffer.from(
    computeSignatureV3({ ...input, timestamp: input.timestamp }),
    'utf8',
  );
  const given = Buffer.from(input.signature, 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    return { ok: false, reason: 'mismatch' };
  return { ok: true };
}

/**
 * Legacy v1 signature: hex SHA-256 of `clientSecret + rawBody` (no timestamp, so it cannot reject
 * replays). Only used for webhook deliveries that carry no v3 header; our handlers are idempotent.
 */
export function verifySignatureV1(input: {
  secret: string;
  rawBody: Uint8Array | string;
  signature: string | undefined;
}): boolean {
  if (!input.signature) return false;
  const body = typeof input.rawBody === 'string' ? input.rawBody : Buffer.from(input.rawBody);
  const expected = Buffer.from(
    createHash('sha256').update(input.secret).update(body).digest('hex'),
    'utf8',
  );
  const given = Buffer.from(input.signature.toLowerCase(), 'utf8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
