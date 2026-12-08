// CLI `platform:create-user`: the only way a platform user appears (ADR 0017).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { verifyPassword } from '../auth/passwords.js';
import { createPrisma } from '../db.js';
import { createPlatformUser } from './create-user.js';
import { base32Decode, totpCode, totpStep, verifyTotp } from './totp.js';
import { createTotpVault } from './vault.js';

const db = createPrisma();
const KEY = 'platform-key-secret-platform-key-secret-1';
const PASSWORD = 'a long platform password';
const mail = (n: string) => `pcli-${n}@platform.test`;
const emails = ['a', 'b', 'c', 'cli', 'own'].map(mail);

afterAll(async () => {
  await purgeAuditLog(db, [], [...emails, 'server-cli']);
  await db.platformUser.deleteMany({ where: { email: { in: emails } } });
  await db.$disconnect();
});

const input = { email: mail('a'), name: 'Оператор', role: 'manager', password: PASSWORD };

describe('createPlatformUser', () => {
  it('stores a hash and an encrypted secret, returns the secret once, writes the journal', async () => {
    const out = await createPlatformUser(db, KEY, {
      ...input,
      email: ` ${mail('a').toUpperCase()}`,
    });
    const row = await db.platformUser.findUniqueOrThrow({ where: { email: mail('a') } });
    expect(row).toMatchObject({
      role: 'manager',
      name: 'Оператор',
      disabledAt: null,
      canImpersonate: false,
    });
    expect(await verifyPassword(row.passwordHash, PASSWORD)).toBe(true);
    const stored = createTotpVault(KEY).decrypt(row.id, row.totpSecretEnc)!;
    expect(stored.equals(base32Decode(out.secret))).toBe(true);
    expect(row.totpSecretEnc).not.toContain(out.secret);
    const now = Date.now();
    expect(verifyTotp(stored, totpCode(base32Decode(out.secret), totpStep(now)), now, 0)).toBe(
      totpStep(now),
    );
    expect(out.uri).toContain(out.secret);
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: row.id } });
    expect(audit).toMatchObject({ actorType: 'platform', action: 'platform_user.create' });
    expect(audit.reason).toBeTruthy();
    expect(audit.after).toEqual({ email: mail('a'), name: 'Оператор', role: 'manager' });
    expect(JSON.stringify(audit)).not.toContain(out.secret);
  });

  it('a platform owner may sign in as a client from the start, a manager may not (ADR 0019)', async () => {
    await createPlatformUser(db, KEY, { ...input, email: mail('own'), role: 'owner' });
    const owner = await db.platformUser.findUniqueOrThrow({ where: { email: mail('own') } });
    expect(owner.canImpersonate).toBe(true);
    const manager = await db.platformUser.findUniqueOrThrow({ where: { email: mail('a') } });
    expect(manager.canImpersonate).toBe(false);
  });

  it.each([
    ['a taken email', {}, /exists/],
    ['a bad email', { email: 'nope' }, /email/i],
    ['a role outside the MVP', { email: mail('b'), role: 'tech' }, /role/i],
    ['a short password', { email: mail('b'), password: 'short' }, /password/i],
    ['the email as password', { email: mail('b'), password: mail('b') }, /password/i],
    ['an empty name', { email: mail('b'), name: ' ' }, /name/i],
  ])('refuses %s', async (_n, over, message) => {
    await expect(createPlatformUser(db, KEY, { ...input, ...over })).rejects.toThrow(message);
  });
});

describe('the command', () => {
  const cli = path.join(import.meta.dirname, '../platform-user-cli.ts');
  const run = (args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, ...env },
      encoding: 'utf8',
      timeout: 60_000,
      input: '',
    });

  it('prints the usage without arguments or with an extra one (a password is never an argument)', () => {
    for (const args of [[], [mail('c'), 'N', 'owner', 'a password in argv']]) {
      const out = run(args, {});
      expect(out.status).toBe(2);
      expect(out.stderr).toMatch(/Usage/);
      expect(out.stderr).not.toContain('a password in argv');
    }
  });

  it('refuses without a key secret', async () => {
    const environments: Record<string, string>[] = [
      {},
      // The production env file has no NODE_ENV: no silent fallback to the session secret.
      { SESSION_SECRET: 's'.repeat(40) },
      {
        NODE_ENV: 'production',
        SESSION_SECRET: 's'.repeat(40),
        PUBLIC_URL: 'https://app.example.org',
      },
    ];
    for (const env of environments) {
      const out = run([mail('c'), 'N', 'owner'], { ...env, PLATFORM_USER_PASSWORD: PASSWORD });
      expect(out.status).toBe(1);
      expect(out.stderr).toMatch(/PLATFORM_KEY_SECRET/);
    }
    expect(await db.platformUser.count({ where: { email: mail('c') } })).toBe(0);
  });

  it('creates the user with the password from the environment and never prints it', async () => {
    const out = run([mail('cli'), 'Власник', 'owner'], {
      PLATFORM_KEY_SECRET: KEY,
      PLATFORM_USER_PASSWORD: PASSWORD,
    });
    expect(out.stderr).toBe('');
    expect(out.status).toBe(0);
    expect(out.stdout).toMatch(/otpauth:\/\/totp\//);
    expect(out.stdout).not.toContain(PASSWORD);
    expect(await db.platformUser.count({ where: { email: mail('cli') } })).toBe(1);
  });
});
