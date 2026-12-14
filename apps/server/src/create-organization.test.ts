// `create-organization` (R1.5): arguments, the empty clinic, the owner invitation, refusals, the
// journal and the exit codes of the command.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../tests/support/purge-platform-audit.js';
import { createOrganization, OrganizationRefusal, parseArgs } from './create-organization-core.js';
import { createPrisma } from './db.js';
import { cabinetLink } from './mail/index.js';
import { hashToken } from './auth/token.js';

const db = createPrisma();
const PREFIX = 'cliorg-';
const mail = (n: string) => `${PREFIX}${n}@example.org`;
const NOW = new Date('2026-12-12T10:00:00Z');

const wipe = async () => {
  const orgs = await db.organization.findMany({
    where: { name: { startsWith: 'CLI Org' } },
    select: { id: true },
  });
  const ids = orgs.map((o) => o.id);
  await purgeAuditLog(db, ids, ['server-cli']);
  await db.invitation.deleteMany({ where: { organizationId: { in: ids } } });
  await db.user.deleteMany({ where: { organizationId: { in: ids } } });
  await db.settings.deleteMany({ where: { organizationId: { in: ids } } });
  await db.language.deleteMany({ where: { organizationId: { in: ids } } });
  await db.organization.deleteMany({ where: { id: { in: ids } } });
};
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await db.$disconnect();
});

describe('parseArgs', () => {
  it('reads both forms, trims and lower-cases', () => {
    expect(parseArgs(['--name', ' CLI Org A ', '--admin-email', 'Boss@Example.ORG'])).toEqual({
      name: 'CLI Org A',
      adminEmail: 'boss@example.org',
      slug: null,
    });
    expect(parseArgs(['--name=CLI Org', '--admin-email=a@b.co', '--slug=cli-org-1'])).toEqual({
      name: 'CLI Org',
      adminEmail: 'a@b.co',
      slug: 'cli-org-1',
    });
  });

  it('refuses missing, empty, long, unsafe, invalid and unknown input', () => {
    const ok = ['--name', 'N', '--admin-email', 'a@b.co'];
    const bad: string[][] = [
      [],
      ['--name', 'N'],
      ['--admin-email', 'a@b.co'],
      ['--name', '   ', '--admin-email', 'a@b.co'],
      ['--name', 'x'.repeat(500), '--admin-email', 'a@b.co'],
      ['--name', 'N‮evil', '--admin-email', 'a@b.co'],
      ['--name', 'N', '--admin-email', 'not-an-email'],
      ['--name', 'N', '--admin-email', `${'a'.repeat(250)}@b.co`],
      [...ok, '--slug', 'Bad Slug'],
      [...ok, '--slug', 'ab'],
      [...ok, '--slug', 'admin'],
      [...ok, '--slug', '123e4567-e89b-12d3-a456-426614174000'],
      [...ok, '--password', 'hunter2'],
      [...ok, 'positional'],
      ['--name'],
      ['--name', 'A', '--name', 'B', '--admin-email', 'a@b.co'],
      ['--name', 'A', '--admin-email', 'a@b.co', '--admin-email=c@d.co'],
      [...ok, '--slug', 'signup'],
    ];
    for (const argv of bad) expect(() => parseArgs(argv), argv.join(' ')).toThrow();
  });

  it('never echoes unknown values back', () => {
    expect(() => parseArgs(['--name', 'N', '--admin-email', 'a@b.co', 'hunter2'])).toThrow(
      /^((?!hunter2).)*$/s,
    );
  });
});

describe('createOrganization', () => {
  it('creates an empty clinic with settings, built-in languages and an owner invitation', async () => {
    const out = await createOrganization(
      db,
      { name: 'CLI Org A', adminEmail: mail('a'), slug: 'cli-org-a' },
      NOW,
    );
    const org = await db.organization.findUniqueOrThrow({ where: { id: out.organizationId } });
    expect(org).toMatchObject({ name: 'CLI Org A', slug: 'cli-org-a', deletedAt: null });
    expect(await db.floor.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await db.doctor.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await db.screen.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await db.user.count({ where: { organizationId: org.id } })).toBe(0);
    expect(await db.settings.count({ where: { organizationId: org.id } })).toBe(1);
    expect(
      (await db.language.findMany({ where: { organizationId: org.id } })).map((l) => l.code).sort(),
    ).toEqual(['en', 'uk']);
    const inv = await db.invitation.findFirstOrThrow({ where: { organizationId: org.id } });
    expect(inv).toMatchObject({ email: mail('a'), role: 'owner', usedAt: null, revokedAt: null });
    // Only the hash is stored; the raw token is returned once.
    expect(inv.tokenHash).toBe(hashToken(out.token));
    expect(inv.tokenHash).not.toBe(out.token);
    expect(inv.expiresAt.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it('journals both steps without the token, the hash or the full address', async () => {
    const out = await createOrganization(
      db,
      { name: 'CLI Org B', adminEmail: mail('b'), slug: null },
      NOW,
    );
    const rows = await db.auditLog.findMany({
      where: { organizationId: out.organizationId },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => r.action).sort()).toEqual(['client.create', 'invitation.create']);
    for (const r of rows) {
      expect(r).toMatchObject({ actorType: 'platform', actor: 'server-cli' });
      const text = JSON.stringify(r);
      expect(text).not.toContain(out.token);
      expect(text).not.toContain(hashToken(out.token));
      expect(text).not.toContain(mail('b'));
    }
  });

  it('refuses a taken slug, a taken name and a known e-mail, and leaves nothing behind', async () => {
    await createOrganization(
      db,
      { name: 'CLI Org C', adminEmail: mail('c'), slug: 'cli-org-c' },
      NOW,
    );
    const before = await db.organization.count({ where: { name: { startsWith: 'CLI Org' } } });
    const refuse = async (a: Parameters<typeof createOrganization>[1], code: string) => {
      const err = await createOrganization(db, a, NOW).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(OrganizationRefusal);
      expect((err as OrganizationRefusal).code).toBe(code);
    };
    await refuse({ name: 'CLI Org D', adminEmail: mail('d'), slug: 'cli-org-c' }, 'slug_taken');
    await refuse({ name: 'cli org c', adminEmail: mail('d'), slug: null }, 'name_taken');
    await refuse({ name: 'CLI Org E', adminEmail: mail('c'), slug: null }, 'email_taken');
    expect(await db.organization.count({ where: { name: { startsWith: 'CLI Org' } } })).toBe(
      before,
    );
  });

  it('refuses an e-mail that already belongs to a user of any clinic', async () => {
    const first = await createOrganization(
      db,
      { name: 'CLI Org F', adminEmail: mail('f'), slug: null },
      NOW,
    );
    await db.user.create({
      data: {
        organizationId: first.organizationId,
        login: `${PREFIX}f-user`,
        passwordHash: 'x',
        email: mail('g'),
        role: 'admin',
      },
    });
    await expect(
      createOrganization(db, { name: 'CLI Org G', adminEmail: mail('g'), slug: null }, NOW),
    ).rejects.toMatchObject({ code: 'email_taken' });
  });

  it('two parallel runs for the same name create one clinic', async () => {
    const run = (n: string) =>
      createOrganization(db, { name: 'CLI Org H', adminEmail: mail(n), slug: null }, NOW);
    const res = await Promise.allSettled([run('h1'), run('h2')]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await db.organization.count({ where: { name: 'CLI Org H' } })).toBe(1);
  });
});

describe('the command', () => {
  const cli = path.join(import.meta.dirname, 'create-organization.ts');
  const run = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['--import', 'tsx', cli, ...args], {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.DATABASE_URL,
        NODE_ENV: 'test',
        PUBLIC_URL: 'https://boards.example.org',
        ...env,
      },
      encoding: 'utf8',
      timeout: 60_000,
    });

  it('exits 2 with the usage on bad arguments, without echoing them', () => {
    const out = run(['--name', 'N', '--admin-email', 'a@b.co', '--password', 'hunter2']);
    expect(out.status).toBe(2);
    expect(out.stderr).toMatch(/Usage/);
    expect(out.stderr).not.toContain('hunter2');
  });

  it('exits 1 without PUBLIC_URL (no address for the link)', () => {
    const out = run(['--name', 'CLI Org I', '--admin-email', mail('i')], { PUBLIC_URL: '' });
    expect(out.status).toBe(1);
    expect(out.stdout).toBe('');
  });

  it('prints the link once on stdout, exits 3 on a repeat, and logs no token', async () => {
    const args = ['--name', 'CLI Org J', '--admin-email', mail('j'), '--slug', 'cli-org-j'];
    const first = run(args);
    expect(first.status, first.stderr).toBe(0);
    const printed = /(\S+#token=([A-Za-z0-9_-]+))/.exec(first.stdout);
    expect(printed).not.toBeNull();
    const token = printed![2]!;
    expect(printed![1]).toBe(
      cabinetLink(
        { publicUrl: 'https://boards.example.org', cabinetBasePath: '/organization' },
        'invite',
        token,
      ),
    );
    expect(printed![1]).toBe(`https://boards.example.org/organization/invite#token=${token}`);
    expect(first.stderr).not.toContain(token);
    const inv = await db.invitation.findFirstOrThrow({ where: { email: mail('j') } });
    expect(inv.tokenHash).toBe(hashToken(token));

    const again = run(args);
    expect(again.status).toBe(3);
    expect(again.stdout).not.toMatch(/token=/);
    expect(await db.organization.count({ where: { name: 'CLI Org J' } })).toBe(1);
  });
});
