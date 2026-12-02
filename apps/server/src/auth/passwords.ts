import argon2 from 'argon2';

/** Same parameters as seed.ts (OWASP minimum for argon2id: m >= 19 MiB, t >= 2, p = 1). */
export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false; // malformed hash: treat as a mismatch, never throw details
  }
}

let dummyHash: Promise<string> | undefined;
/**
 * Burns the same CPU time as a real verification, for logins that do not exist (equalises
 * response time so the login field cannot be used to enumerate accounts).
 */
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('medtablo-timing-equalisation');
  await verifyPassword(await dummyHash, password);
}
