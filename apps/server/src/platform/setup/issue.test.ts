// `create-superadmin`: arguments, the refusal rules, the stored link and the journal (ADR 0023).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import { createPrisma } from '../../db.js';
import { issueSuperadminSetup, parseArgs, SuperadminRefusal } from './issue.js';
import { hashSetupToken, SETUP_PENDING_MARKER, SETUP_TOKEN_TTL_MS } from './pending.js';
import { setupLink, setupPageUrl } from './link.js';

const db = createPrisma();
const mail = (n: string) => `csa-${n}@platform.test`;
const names = ['a', 'b', 'c', 'cli', 'cli2', 'active', 'mgr'];
const emails = names.map(mail);

const wipe = async () => {
  await purgeAuditLog(db, [], [...emails, 'server-cli']);
  await db.platformUser.deleteMany({ where: { email: { in: emails } } });
};
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await db.$disconnect();
});

const activeOwner = (n: string) =>
  db.platformUser.create({
    data: {
      email: mail(n),
      role: 'owner',
      passwordHash: 'x',
      totpSecretEnc: 'x',
    },
  });

describe('parseArgs', () => {
  it('lower-cases and trims the email, reads both forms and --force', () => {
    expect(parseArgs(['--email', '  Boss@Example.ORG '])).toEqual({
      email: 'boss@example.org',
      force: false,
    });
    expect(parseArgs(['--force', '--email=Boss@Example.org'])).toEqual({
      email: 'boss@example.org',
      force: true,
    });
  });

  it('refuses a missing, empty or invalid email and unknown or positional arguments', () => {
    for (const argv of [
      [],
      ['--email'],
      ['--email', ''],
      ['--email', 'not-an-email'],
      ['--email', `${'a'.repeat(250)}@x.org`],
      ['boss@example.org'],
      ['--email', 'a@b.org', '--password', 'secret-in-argv'],
      ['--email', 'a@b.org', 'extra'],
    ]) {
      expect(() => parseArgs(argv)).toThrow();
    }
    expect(() => parseArgs(['--email', 'a@b.org', '--password', 'secret-in-argv'])).toThrow(
      /Unknown argument/,
    );
  });
});

describe('issueSuperadminSetup', () => {
  it('does not re-issue a manager of the team screen who awaits the setup', async () => {
    const user = await db.platformUser.create({
      data: {
        email: mail('mgr'),
        role: 'manager',
        passwordHash: SETUP_PENDING_MARKER,
        totpSecretEnc: SETUP_PENDING_MARKER,
        disabledAt: new Date(),
      },
    });
    const refused = issueSuperadminSetup(db, { email: mail('mgr'), force: true });
    await expect(refused).rejects.toMatchObject({ code: 'email_taken' });
    await expect(refused).rejects.toThrow(/«Команда»/);
    await expect(refused).rejects.not.toThrow(/reset-user/);
    expect(await db.platformSetupToken.count({ where: { platformUserId: user.id } })).toBe(0);
  });

  it('creates an owner that awaits the setup, with a hashed 30-minute link and a journal row', async () => {
    const started = Date.now();
    const out = await issueSuperadminSetup(db, { email: mail('a'), force: false });
    expect(out.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(out.reissued).toBe(false);

    const user = await db.platformUser.findUniqueOrThrow({ where: { email: mail('a') } });
    expect(user).toMatchObject({
      role: 'owner',
      passwordHash: SETUP_PENDING_MARKER,
      totpSecretEnc: SETUP_PENDING_MARKER,
    });
    expect(user.disabledAt).not.toBeNull();

    const rows = await db.platformSetupToken.findMany({ where: { platformUserId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(hashSetupToken(out.token));
    expect(JSON.stringify(rows)).not.toContain(out.token);
    expect(rows[0]!.usedAt).toBeNull();
    expect(rows[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime()).toBe(SETUP_TOKEN_TTL_MS);
    expect(rows[0]!.createdAt.getTime()).toBeGreaterThanOrEqual(started - 1000);

    const audit = await db.auditLog.findMany({ where: { entityId: user.id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorType: 'platform',
      actor: 'server-cli',
      action: 'platform_user.setup_issued',
    });
    expect(audit[0]!.reason).toBeTruthy();
    const dump = JSON.stringify(audit);
    expect(dump).not.toContain(out.token);
    expect(dump).not.toContain(hashSetupToken(out.token));
  });

  it('refuses without --force when an active owner exists, and creates nothing', async () => {
    await activeOwner('active');
    const err = await issueSuperadminSetup(db, { email: mail('a'), force: false }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SuperadminRefusal);
    expect((err as SuperadminRefusal).code).toBe('owner_exists');
    expect(await db.platformUser.count({ where: { email: mail('a') } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: 'platform_user.setup_issued' } })).toBe(0);
  });

  it('an owner who is disabled does not count as active', async () => {
    await db.platformUser.create({
      data: {
        email: mail('active'),
        role: 'owner',
        passwordHash: 'x',
        totpSecretEnc: 'x',
        disabledAt: new Date(),
      },
    });
    await expect(
      issueSuperadminSetup(db, { email: mail('a'), force: false }),
    ).resolves.toBeTruthy();
  });

  it('a manager does not count as a superadmin', async () => {
    await db.platformUser.create({
      data: { email: mail('active'), role: 'manager', passwordHash: 'x', totpSecretEnc: 'x' },
    });
    await expect(
      issueSuperadminSetup(db, { email: mail('a'), force: false }),
    ).resolves.toBeTruthy();
  });

  it('--force adds a second superadmin next to an active one', async () => {
    await activeOwner('active');
    const out = await issueSuperadminSetup(db, { email: mail('b'), force: true });
    expect(out.reissued).toBe(false);
    expect(
      await db.platformUser.count({ where: { email: { in: [mail('active'), mail('b')] } } }),
    ).toBe(2);
  });

  it('never takes over an existing finished account, even with --force', async () => {
    const owner = await activeOwner('active');
    const err = await issueSuperadminSetup(db, { email: mail('active'), force: true }).catch(
      (e: unknown) => e,
    );
    expect((err as SuperadminRefusal).code).toBe('email_taken');
    const after = await db.platformUser.findUniqueOrThrow({ where: { id: owner.id } });
    expect(after.passwordHash).toBe('x');
    expect(await db.platformSetupToken.count({ where: { platformUserId: owner.id } })).toBe(0);
  });

  it('an unfinished setup needs --force to get a new link; the old links stop at once', async () => {
    const first = await issueSuperadminSetup(db, { email: mail('a'), force: false });
    for (const email of [mail('a'), mail('b')]) {
      const err = await issueSuperadminSetup(db, { email, force: false }).catch((e: unknown) => e);
      expect((err as SuperadminRefusal).code).toBe('pending_exists');
    }
    const second = await issueSuperadminSetup(db, { email: mail('a'), force: true });
    expect(second.reissued).toBe(true);
    expect(second.token).not.toBe(first.token);
    const user = await db.platformUser.findUniqueOrThrow({ where: { email: mail('a') } });
    const rows = await db.platformSetupToken.findMany({ where: { platformUserId: user.id } });
    expect(rows).toHaveLength(2);
    const old = rows.find((r) => r.tokenHash === hashSetupToken(first.token))!;
    const fresh = rows.find((r) => r.tokenHash === hashSetupToken(second.token))!;
    expect(old.usedAt).not.toBeNull();
    expect(fresh.usedAt).toBeNull();
    const audit = await db.auditLog.findMany({
      where: { entityId: user.id, action: 'platform_user.setup_issued' },
    });
    expect(audit).toHaveLength(2);
  });

  it('two parallel runs without --force make exactly one superadmin', async () => {
    const results = await Promise.allSettled([
      issueSuperadminSetup(db, { email: mail('a'), force: false }),
      issueSuperadminSetup(db, { email: mail('b'), force: false }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.platformUser.count({ where: { email: { in: [mail('a'), mail('b')] } } })).toBe(
      1,
    );
  });
});

describe('the link', () => {
  const base = { DATABASE_URL: 'postgresql://x', NODE_ENV: 'test' };

  it('is built from the configuration: PLATFORM_SETUP_URL or the first platform origin', () => {
    expect(setupPageUrl({ ...base, PLATFORM_ORIGINS: 'https://super.example.org' }).href).toBe(
      'https://super.example.org/admin/setup',
    );
    const page = setupPageUrl({
      ...base,
      PLATFORM_ORIGINS: 'https://super.example.org',
      PLATFORM_SETUP_URL: 'https://super.example.org/start',
    });
    expect(setupLink(page, 'abc')).toBe('https://super.example.org/start#token=abc');
  });

  it('the default page follows SUPERADMIN_BASE_PATH', () => {
    expect(
      setupPageUrl({
        ...base,
        PLATFORM_ORIGINS: 'https://display.example.org',
        SUPERADMIN_BASE_PATH: '/ops',
      }).href,
    ).toBe('https://display.example.org/ops/setup');
  });

  it('refuses another origin, plain http, credentials, a query or no address at all', () => {
    const origins = { ...base, PLATFORM_ORIGINS: 'https://super.example.org' };
    for (const url of [
      'https://evil.example.com/setup',
      'http://super.example.org/setup',
      'https://u:p@super.example.org/setup',
      'https://super.example.org/setup?x=1',
      'https://super.example.org/setup#token=x',
      'ftp://super.example.org/setup',
      'not a url',
    ]) {
      expect(() => setupPageUrl({ ...origins, PLATFORM_SETUP_URL: url })).toThrow();
    }
    expect(() =>
      setupPageUrl({ ...base, NODE_ENV: 'production', SESSION_SECRET: 's'.repeat(40) }),
    ).toThrow();
  });
});

describe('the command', () => {
  const cli = path.join(import.meta.dirname, '../../platform-superadmin-cli.ts');
  const KEY = 'platform-key-secret-platform-key-secret-1';
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.DATABASE_URL,
        PLATFORM_KEY_SECRET: KEY,
        PLATFORM_ORIGINS: 'https://super.example.org',
        ...env,
      },
      encoding: 'utf8',
      timeout: 60_000,
    });

  it('exits 2 with the usage on bad arguments', () => {
    for (const args of [
      [],
      ['--email', 'nope'],
      ['--email', mail('cli'), '--password', 'hunter2'],
    ]) {
      const out = run(args);
      expect(out.status).toBe(2);
      expect(out.stderr).toMatch(/Usage/);
      expect(out.stderr).not.toContain('hunter2');
    }
  });

  it('exits 1 without the key secret', () => {
    expect(run(['--email', mail('cli')], { PLATFORM_KEY_SECRET: '' }).status).toBe(1);
  });

  it('prints the link once, exits 3 when a superadmin exists, 0 with --force', async () => {
    const first = run(['--email', mail('cli')]);
    expect(first.status).toBe(0);
    const link = /https:\/\/super\.example\.org\/admin\/setup#token=[A-Za-z0-9_-]{43}/.exec(
      first.stdout,
    )?.[0];
    expect(link).toBeTruthy();
    const token = new URLSearchParams(new URL(link!).hash.slice(1)).get('token')!;
    expect(first.stderr).not.toContain(token);
    const row = await db.platformSetupToken.findUnique({
      where: { tokenHash: hashSetupToken(token) },
    });
    expect(row).not.toBeNull();

    // The pending one blocks a second run without --force.
    const refused = run(['--email', mail('cli2')]);
    expect(refused.status).toBe(3);
    expect(refused.stdout).not.toMatch(/token=/);
    expect(await db.platformUser.count({ where: { email: mail('cli2') } })).toBe(0);

    const forced = run(['--email', mail('cli2'), '--force']);
    expect(forced.status).toBe(0);
    expect(forced.stdout).toMatch(/token=/);
  });

  it('exits 3 when an active superadmin exists', async () => {
    await activeOwner('active');
    const out = run(['--email', mail('cli')]);
    expect(out.status).toBe(3);
    expect(out.stdout).toBe('');
  });
});
