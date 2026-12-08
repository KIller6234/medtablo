// Creates a platform user together with the TOTP secret: there is no password-only state and no
// enrolment page (ADR 0017). Used by the server owner's CLI only.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hashPassword } from '../auth/passwords.js';
import type { PrismaClient } from '../db.js';
import { writePlatformAudit } from './audit.js';
import { PLATFORM_MVP_ROLES, type PlatformMvpRole } from './roles.js';
import { base32Encode, generateTotpSecret, otpauthUri } from './totp.js';
import { createTotpVault } from './vault.js';

export const PLATFORM_PASSWORD_MIN = 12;

const input = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Invalid email').max(254)),
  name: z.string().trim().min(1, 'The name is empty').max(100, 'The name is too long'),
  role: z.enum(PLATFORM_MVP_ROLES as [PlatformMvpRole, ...PlatformMvpRole[]], {
    message: `The role must be one of: ${PLATFORM_MVP_ROLES.join(', ')}`,
  }),
  password: z
    .string()
    .min(PLATFORM_PASSWORD_MIN, `The password needs at least ${PLATFORM_PASSWORD_MIN} characters`)
    .max(256, 'The password is too long'),
});

/** Email and password of a new or reset account; throws with the messages only. */
export function parseCredentials(raw: { email: string; password: string }) {
  const parsed = input.pick({ email: true, password: true }).safeParse(raw);
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join('; '));
  if (parsed.data.password.toLowerCase() === parsed.data.email) {
    throw new Error('The password must not be the email');
  }
  return parsed.data;
}

/** A new TOTP secret: what is stored and what is shown to the operator once. */
export function issueTotpSecret(keySecret: string, userId: string, email: string) {
  const secret = generateTotpSecret();
  const encoded = base32Encode(secret);
  return {
    totpSecretEnc: createTotpVault(keySecret).encrypt(userId, secret),
    secret: encoded,
    uri: otpauthUri(email, encoded),
  };
}

export async function createPlatformUser(
  db: PrismaClient,
  keySecret: string,
  raw: { email: string; name: string; role: string; password: string },
): Promise<{ email: string; secret: string; uri: string }> {
  const parsed = input.safeParse(raw);
  // Messages only: the issues of a password never carry its value.
  if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join('; '));
  const { name, role } = parsed.data;
  const { email, password } = parseCredentials(parsed.data);
  if (await db.platformUser.findUnique({ where: { email }, select: { id: true } })) {
    throw new Error('A platform user with this email already exists');
  }
  const id = randomUUID();
  const passwordHash = await hashPassword(password);
  const { totpSecretEnc, secret, uri } = issueTotpSecret(keySecret, id, email);
  await db.$transaction(async (tx) => {
    await tx.platformUser.create({
      // The platform owner always may sign in as a client (ADR 0019); the others are granted it.
      data: {
        id,
        email,
        name,
        role,
        passwordHash,
        totpSecretEnc,
        canImpersonate: role === 'owner',
      },
    });
    await writePlatformAudit(tx, {
      actor: { id: '', email: 'server-cli' },
      ip: null,
      action: 'platform_user.create',
      entity: 'platform_user',
      entityId: id,
      after: { email, name, role },
      reason: 'Created on the server with platform:create-user',
    });
  });
  return { email, secret, uri };
}
