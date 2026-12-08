// CLI `platform:reset-user` / `platform:disable-user`: the way out after a lost phone or a leak.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { verifyPassword } from '../auth/passwords.js';
import { createPrisma } from '../db.js';
import { createPlatformUser } from './create-user.js';
import { disablePlatformUser, resetPlatformUser } from './recover-user.js';
import { base32Decode } from './totp.js';
import { createTotpVault } from './vault.js';

const db = createPrisma();
const KEY = 'platform-key-secret-platform-key-secret-1';
const OLD = 'the old platform password';
const NEW = 'the new platform password';
const mail = (n: string) => `precover-${n}@platform.test`;
const emails = ['reset', 'disable', 'cli', 'bad', 'other', 'support-r', 'support-d'].map(mail);
let clinic: string | undefined;

afterAll(async () => {
  if (clinic) {
    await purgeAuditLog(db, [clinic]);
    await db.session.deleteMany({ where: { organizationId: clinic } });
    await db.user.deleteMany({ where: { organizationId: clinic } });
    await db.organization.delete({ where: { id: clinic } });
  }
  await purgeAuditLog(db, [], [...emails, 'server-cli']);
  await db.platformUser.deleteMany({ where: { email: { in: emails } } });
  await db.$disconnect();
});

/** A user with a live session, a pending support ticket and a locked, used-up account. */
async function signedIn(name: string) {
  const email = mail(name);
  const created = await createPlatformUser(db, KEY, {
    email,
    name,
    role: 'owner',
    password: OLD,
  });
  const row = await db.platformUser.update({
    where: { email },
    data: { failedAttempts: 5, lockedUntil: new Date(Date.now() + 60_000), lastTotpStep: 999 },
  });
  await db.platformSession.create({
    data: {
      userId: row.id,
      tokenHash: randomBytes(32).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const now = new Date();
  await db.impersonationTicket.create({
    data: {
      platformUserId: row.id,
      organizationId: 'org-none',
      tokenHash: randomBytes(32).toString('hex'),
      createdAt: now,
      expiresAt: new Date(now.getTime() + 30_000),
    },
  });
  return { ...row, secret: created.secret };
}

const left = async (userId: string) =>
  (await db.platformSession.count({ where: { userId } })) +
  (await db.impersonationTicket.count({ where: { platformUserId: userId } }));

const journal = (entityId: string, action: string) =>
  db.auditLog.findFirstOrThrow({ where: { entityId, action } });

describe('resetPlatformUser', () => {
  it('replaces password and TOTP, unlocks, enables, ends sessions and journals', async () => {
    const before = await signedIn('reset');
    await db.platformUser.update({ where: { id: before.id }, data: { disabledAt: new Date() } });
    const out = await resetPlatformUser(db, KEY, {
      email: ` ${mail('reset').toUpperCase()}`,
      password: NEW,
    });
    const row = await db.platformUser.findUniqueOrThrow({ where: { id: before.id } });
    expect(row).toMatchObject({
      failedAttempts: 0,
      lockedUntil: null,
      lastTotpStep: 0,
      disabledAt: null,
    });
    expect(await verifyPassword(row.passwordHash, NEW)).toBe(true);
    expect(await verifyPassword(row.passwordHash, OLD)).toBe(false);
    expect(out.secret).not.toBe(before.secret);
    const stored = createTotpVault(KEY).decrypt(row.id, row.totpSecretEnc)!;
    expect(stored.equals(base32Decode(out.secret))).toBe(true);
    expect(out.uri).toContain(out.secret);
    expect(await left(before.id)).toBe(0);
    const audit = await journal(before.id, 'platform_user.reset');
    expect(audit).toMatchObject({ actorType: 'platform', actor: 'server-cli' });
    expect(audit.reason).toBeTruthy();
    expect(audit.before).toEqual({ disabled: true });
    expect(audit.after).toEqual({ disabled: false });
    expect(JSON.stringify(audit)).not.toContain(out.secret);
    expect(JSON.stringify(audit)).not.toContain(NEW);
  });

  it.each([
    ['an unknown email', { email: mail('other'), password: NEW }, /not found/i],
    ['a short password', { email: mail('reset'), password: 'short' }, /password/i],
    ['the email as password', { email: mail('reset'), password: mail('reset') }, /password/i],
  ])('refuses %s', async (_n, input, message) => {
    await expect(resetPlatformUser(db, KEY, input)).rejects.toThrow(message);
  });
});

describe('disablePlatformUser', () => {
  it('disables, ends sessions and journals; a second run keeps the first date', async () => {
    const user = await signedIn('disable');
    await disablePlatformUser(db, mail('disable'));
    const first = await db.platformUser.findUniqueOrThrow({ where: { id: user.id } });
    expect(first.disabledAt).not.toBeNull();
    expect(await left(user.id)).toBe(0);
    const audit = await journal(user.id, 'platform_user.disable');
    expect(audit).toMatchObject({ actorType: 'platform', actor: 'server-cli' });
    expect(audit.after).toEqual({ disabled: true });
    await disablePlatformUser(db, mail('disable'));
    const second = await db.platformUser.findUniqueOrThrow({ where: { id: user.id } });
    expect(second.disabledAt).toEqual(first.disabledAt);
  });

  it('refuses an unknown email', async () => {
    await expect(disablePlatformUser(db, mail('other'))).rejects.toThrow(/not found/i);
  });
});

describe('support sessions in a client cabinet', () => {
  it.each([
    ['support-r', () => resetPlatformUser(db, KEY, { email: mail('support-r'), password: NEW })],
    ['support-d', () => disablePlatformUser(db, mail('support-d'))],
  ])('end with %s; other sessions stay', async (name, run) => {
    const staff = await signedIn(name);
    clinic ??= (await db.organization.create({ data: { name: 'precover clinic' } })).id;
    const organizationId = clinic;
    const { id: userId } = await db.user.create({
      data: { organizationId, login: mail(name), name, role: 'admin', passwordHash: 'x' },
    });
    let supportSessionId = '';
    for (const impersonatedBy of [staff.id, 'another-staff', null]) {
      const created = await db.session.create({
        data: {
          organizationId,
          userId,
          impersonatedBy,
          tokenHash: randomBytes(32).toString('hex'),
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      if (impersonatedBy === staff.id) supportSessionId = created.id;
    }
    await run();
    const ended = await db.auditLog.findMany({
      where: { action: 'impersonation.end', entityId: supportSessionId },
    });
    expect(ended).toHaveLength(1);
    expect(ended[0]).toMatchObject({
      organizationId,
      impersonatedBy: staff.id,
      after: { endedBy: 'revoked' },
    });
    const rest = await db.session.findMany({ where: { userId } });
    expect(rest.map((s) => s.impersonatedBy).sort()).toEqual(['another-staff', null]);
  });
});

describe('the command', () => {
  const cli = path.join(import.meta.dirname, '../platform-recover-cli.ts');
  const run = (args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, ...env },
      encoding: 'utf8',
      timeout: 60_000,
      input: '',
    });

  it('prints the usage for no, an unknown or an extra argument', () => {
    for (const args of [
      [],
      ['reset'],
      ['delete', mail('cli')],
      ['reset', mail('cli'), 'a password in argv'],
    ]) {
      const out = run(args, {});
      expect(out.status).toBe(2);
      expect(out.stderr).toMatch(/Usage/);
      expect(out.stderr).not.toContain('a password in argv');
    }
  });

  it('reset needs the key secret itself, disable does not', async () => {
    await signedIn('cli');
    const refused = run(['reset', mail('cli')], {
      SESSION_SECRET: 's'.repeat(40),
      PLATFORM_USER_PASSWORD: NEW,
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/PLATFORM_KEY_SECRET/);

    const reset = run(['reset', mail('cli')], {
      PLATFORM_KEY_SECRET: KEY,
      PLATFORM_USER_PASSWORD: NEW,
    });
    expect(reset.stderr).toBe('');
    expect(reset.status).toBe(0);
    expect(reset.stdout).toMatch(/otpauth:\/\/totp\//);
    expect(reset.stdout).not.toContain(NEW);

    const disabled = run(['disable', mail('cli')], {});
    expect(disabled.stderr).toBe('');
    expect(disabled.status).toBe(0);
    const row = await db.platformUser.findUniqueOrThrow({ where: { email: mail('cli') } });
    expect(row.disabledAt).not.toBeNull();
  });
});
