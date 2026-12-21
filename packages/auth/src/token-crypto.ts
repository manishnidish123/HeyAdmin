import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** Plain byte arrays so Prisma `Bytes` columns (Uint8Array) and Buffers both fit. */
export interface SealedTokens {
  accessTokenEnc: Uint8Array<ArrayBuffer>;
  refreshTokenEnc: Uint8Array<ArrayBuffer>;
  /** The per-credential data key, encrypted under the master key. */
  dataKeyWrapped: Uint8Array<ArrayBuffer>;
  /** Which master key wrapped the data key (supports rotation). */
  encKeyId: string;
}

interface Key {
  id: string;
  key: Buffer;
}

/** Layout: nonce(12) | tag(16) | ciphertext. */
function seal(key: Buffer, plaintext: Buffer, aad: string): Uint8Array<ArrayBuffer> {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, nonce);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  // Copy into a plain Uint8Array so the type is ArrayBuffer-backed (what Prisma expects).
  return new Uint8Array(Buffer.concat([nonce, cipher.getAuthTag(), ct]));
}

function open(key: Buffer, blob: Uint8Array, aad: string): Buffer {
  if (blob.length < NONCE_BYTES + TAG_BYTES) throw new Error('ciphertext too short');
  const buf = Buffer.from(blob);
  const nonce = buf.subarray(0, NONCE_BYTES);
  const tag = buf.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES);
  const ct = buf.subarray(NONCE_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, key, nonce);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

/**
 * Envelope encryption for OAuth tokens. Each credential gets a fresh random data key; that key
 * encrypts the tokens and is itself wrapped by a master key from the keyring. The `aad` string
 * (e.g. `cred:<installationId>`) is authenticated but not stored, so a ciphertext copied onto a
 * different row fails to decrypt. In production the master key can later move to a KMS: only
 * wrap/unwrap changes, not the stored format.
 */
export class TokenCipher {
  private readonly keys: Key[];

  constructor(keys: Key[]) {
    if (keys.length === 0) throw new Error('TokenCipher needs at least one key');
    for (const k of keys)
      if (k.key.length !== KEY_BYTES) throw new Error(`key "${k.id}" must be ${KEY_BYTES} bytes`);
    this.keys = keys;
  }

  /** Parses `id:base64,id2:base64` (newest first). Throws with a safe message on bad input. */
  static fromSpec(spec: string): TokenCipher {
    const keys = spec
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const idx = part.indexOf(':');
        if (idx <= 0) throw new Error('TOKEN_ENCRYPTION_KEYS entries must look like id:base64key');
        return { id: part.slice(0, idx), key: Buffer.from(part.slice(idx + 1), 'base64') };
      });
    return new TokenCipher(keys);
  }

  sealTokens(tokens: { accessToken: string; refreshToken: string }, aad: string): SealedTokens {
    const current = this.keys[0]!;
    const dataKey = randomBytes(KEY_BYTES);
    return {
      accessTokenEnc: seal(dataKey, Buffer.from(tokens.accessToken, 'utf8'), aad),
      refreshTokenEnc: seal(dataKey, Buffer.from(tokens.refreshToken, 'utf8'), aad),
      dataKeyWrapped: seal(current.key, dataKey, aad),
      encKeyId: current.id,
    };
  }

  openTokens(sealed: SealedTokens, aad: string): { accessToken: string; refreshToken: string } {
    const master = this.keys.find((k) => k.id === sealed.encKeyId);
    if (!master) throw new Error(`unknown encryption key id "${sealed.encKeyId}"`);
    const dataKey = open(master.key, sealed.dataKeyWrapped, aad);
    return {
      accessToken: open(dataKey, sealed.accessTokenEnc, aad).toString('utf8'),
      refreshToken: open(dataKey, sealed.refreshTokenEnc, aad).toString('utf8'),
    };
  }

  /** True if the stored key is not the current one (a re-seal on next write migrates it). */
  needsRotation(sealed: Pick<SealedTokens, 'encKeyId'>): boolean {
    return sealed.encKeyId !== this.keys[0]!.id;
  }
}
