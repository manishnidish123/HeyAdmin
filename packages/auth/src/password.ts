import { hash, verify } from '@node-rs/argon2';

// Argon2id with OWASP's minimum recommended parameters (19 MiB, 2 iterations, 1 lane).
// Algorithm 2 = Argon2id in @node-rs/argon2.
const OPTIONS = { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

/** Returns false (never throws) for a malformed stored hash, so callers cannot be crashed by bad data. */
export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * Burns the same CPU as a real verification. Call it when the account does not exist so
 * response time does not reveal whether an email is registered.
 */
export async function verifyDummyPassword(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-equalisation');
  await verifyPassword(await dummyHash, password);
}
