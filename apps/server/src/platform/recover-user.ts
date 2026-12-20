// The server owner's way out after a lost phone or a leaked password (CLI only, no HTTP route).
// Both operations end every session (support sessions in client cabinets too) and pending support
// ticket and write the platform journal.
import { revokeSupportAccess } from '../auth/impersonation.js';
import { hashPassword } from '../auth/passwords.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { writePlatformAudit } from './audit.js';
import { SETUP_PENDING_MARKER } from './setup/pending.js';
import { issueTotpSecret, parseCredentials } from './create-user.js';

const normalize = (email: string) => email.trim().toLowerCase();

async function findUser(db: PrismaClient, email: string) {
  const user = await db.platformUser.findUnique({
    where: { email: normalize(email) },
    select: { id: true, email: true, disabledAt: true, passwordHash: true },
  });
  if (!user) throw new Error('Platform user not found');
  return user;
}

/**
 * Call AFTER updating the user row in the same transaction: a sign-in in flight then waits on the
 * row lock, sees the change and creates no session.
 */
async function endAccess(
  tx: Prisma.TransactionClient,
  staff: { id: string; email: string },
): Promise<void> {
  await tx.platformSession.deleteMany({ where: { userId: staff.id } });
  // Pending tickets and the support sessions already opened in client cabinets, of every
  // organization: each of those is journalled as ended.
  await revokeSupportAccess(tx, staff, null);
}

const journal = (
  tx: Prisma.TransactionClient,
  userId: string,
  action: string,
  disabled: { before: boolean; after: boolean },
  command: string,
) =>
  writePlatformAudit(tx, {
    actor: { id: '', email: 'server-cli' },
    ip: null,
    action,
    entity: 'platform_user',
    entityId: userId,
    before: { disabled: disabled.before },
    after: { disabled: disabled.after },
    reason: `Done on the server with ${command}`,
  });

/** New password and TOTP secret; unlocks and re-enables the account. */
export async function resetPlatformUser(
  db: PrismaClient,
  keySecret: string,
  raw: { email: string; password: string },
): Promise<{ email: string; secret: string; uri: string }> {
  const user = await findUser(db, raw.email);
  if (user.passwordHash === SETUP_PENDING_MARKER) {
    throw new Error(
      'The setup of this user is not finished: issue a link on the "Team" screen, or (owner) with create-superadmin --email <email> --force',
    );
  }
  const { password } = parseCredentials({ email: user.email, password: raw.password });
  const passwordHash = await hashPassword(password);
  const { totpSecretEnc, secret, uri } = issueTotpSecret(keySecret, user.id, user.email);
  await db.$transaction(async (tx) => {
    await tx.platformUser.update({
      where: { id: user.id },
      data: {
        passwordHash,
        totpSecretEnc,
        lastTotpStep: 0,
        failedAttempts: 0,
        lockedUntil: null,
        disabledAt: null,
      },
    });
    await endAccess(tx, user);
    await journal(
      tx,
      user.id,
      'platform_user.reset',
      { before: user.disabledAt !== null, after: false },
      'platform:reset-user',
    );
  });
  return { email: user.email, secret, uri };
}

export async function disablePlatformUser(
  db: PrismaClient,
  email: string,
): Promise<{ email: string }> {
  const user = await findUser(db, email);
  await db.$transaction(async (tx) => {
    // The first date stays: a second run only ends what is left.
    await tx.platformUser.updateMany({
      where: { id: user.id, disabledAt: null },
      data: { disabledAt: new Date() },
    });
    // A setup link must not outlive the disabling: it would enable the account again.
    await tx.platformSetupToken.updateMany({
      where: { platformUserId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });
    await endAccess(tx, user);
    await journal(
      tx,
      user.id,
      'platform_user.disable',
      { before: user.disabledAt !== null, after: true },
      'platform:disable-user',
    );
  });
  return { email: user.email };
}
