// КК-5 (ADR 0046): one letter per episode of a screen being offline, a letter when it is back,
// nothing for other clinics, closed or suspended accesses, never-online or unpaired screens.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MailDeliveryError, type MailMessage, type MailTransport } from '../mail/index.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { createEntitlements } from '../platform/entitlements/index.js';
import { runOfflineNoticeJob, type OfflineNoticeOptions } from './offline-notices.js';

let db: PrismaClient;
const orgs: string[] = [];
let seq = 0;
const MIN = 60_000;
const T0 = Date.parse('2026-12-25T12:00:00Z');
let now = T0;
const ago = (minutes: number) => new Date(now - minutes * MIN);

function outbox(...errors: Error[]) {
  const sent: MailMessage[] = [];
  const transport: MailTransport = {
    async send(m) {
      const err = errors.shift();
      if (err) throw err;
      sent.push(m);
    },
  };
  return { sent, transport };
}

interface OrgOptions {
  enabled?: boolean;
  thresholdMin?: number;
  status?: 'trial' | 'active' | 'past_due' | 'suspended' | 'closed' | null;
  users?: { role: 'owner' | 'admin' | 'editor'; verified?: boolean }[];
  recipients?: 'chosen-editor' | 'none';
  lang?: string;
  name?: string;
}

async function org(o: OrgOptions = {}) {
  const id = (await db.organization.create({ data: { name: o.name ?? 'Лікарня №1' } })).id;
  orgs.push(id);
  const users: { id: string; role: string; email: string }[] = [];
  for (const u of o.users ?? [{ role: 'owner' }]) {
    seq += 1;
    const email = `${u.role}${seq}-${process.pid}@example.org`;
    const row = await db.user.create({
      data: {
        organizationId: id,
        login: `offn-${process.pid}-${Date.now()}-${seq}`,
        passwordHash: 'x',
        role: u.role,
        email,
        emailVerifiedAt: u.verified === false ? null : new Date(),
      },
    });
    users.push({ id: row.id, role: u.role, email });
  }
  if (o.status !== null) {
    await db.entitlement.create({
      data: {
        organizationId: id,
        productCode: 'medical',
        limits: { screens: 5, branches: 1, users: 5 },
        startsAt: new Date(T0 - 90 * 86_400_000),
        endsAt: new Date(T0 + 90 * 86_400_000),
        kind: 'subscription',
        status: o.status ?? 'active',
        createdBy: 'system',
      },
    });
  }
  if (o.enabled !== false) {
    await db.offlineNotifySettings.create({
      data: {
        organizationId: id,
        enabled: true,
        thresholdMin: o.thresholdMin ?? 30,
        recipientIds:
          o.recipients === 'chosen-editor'
            ? users.filter((u) => u.role === 'editor').map((u) => u.id)
            : [],
        updatedBy: 'test',
      },
    });
  }
  if (o.lang) {
    await db.settings.create({
      data: {
        organizationId: id,
        langRotation: { langs: [o.lang], seconds: 15 },
        alerts: {},
        queue: {},
      },
    });
  }
  invalidateEntitlements(id);
  return { id, users };
}

async function screen(
  organizationId: string,
  seen: number | null,
  over: Partial<Prisma.ScreenUncheckedCreateInput> = {},
) {
  seq += 1;
  return db.screen.create({
    data: {
      organizationId,
      name: over.name ?? `Екран ${seq}`,
      tokenHash: `hash-${process.pid}-${Date.now()}-${seq}`,
      lastSeenAt: seen === null ? null : ago(seen),
      ...over,
    },
  });
}

const run = (transport: MailTransport, extra: Partial<OfflineNoticeOptions> = {}) =>
  runOfflineNoticeJob({
    db,
    transport,
    entitlements: createEntitlements({ db, clock: () => now }),
    clock: () => now,
    cabinetUrl: 'https://board.example.org/organization/',
    organizationIds: orgs,
    ...extra,
  });

const clean = async () => {
  const where = { organizationId: { in: orgs } };
  await db.screenOfflineNotice.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.offlineNotifySettings.deleteMany({ where });
  await db.settings.deleteMany({ where });
  await db.entitlement.deleteMany({ where });
  await db.user.deleteMany({ where });
};
beforeAll(async () => {
  db = createPrisma();
  await db.$queryRaw`select 1`;
}, 600_000);
beforeEach(async () => {
  now = T0;
  await clean();
});
afterAll(async () => {
  await clean();
  await db.organization.deleteMany({ where: { id: { in: orgs } } });
  await db.$disconnect();
});

describe('offline letter', () => {
  it('sends one letter for the screens offline longer than the threshold', async () => {
    const o = await org();
    await screen(o.id, 45, { name: 'Вхід' });
    await screen(o.id, 10, { name: 'Онлайн' });
    const m = outbox();
    const r = await run(m.transport);
    expect(r.offline).toBe(1);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]!.to).toBe(o.users[0]!.email);
    expect(m.sent[0]!.kind).toBe('screen_offline');
    expect(m.sent[0]!.text).toContain('Вхід (45 хв)');
    expect(m.sent[0]!.text).not.toContain('Онлайн');
    expect(m.sent[0]!.text).toContain('https://board.example.org/organization/');
  });

  it('groups several screens of a clinic in one letter', async () => {
    const o = await org();
    await screen(o.id, 40, { name: 'А' });
    await screen(o.id, 50, { name: 'Б' });
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]!.text).toContain('- А');
    expect(m.sent[0]!.text).toContain('- Б');
  });

  it('does not repeat: the same episode gives one letter, also for a fresh run', async () => {
    const o = await org();
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    now += 5 * MIN;
    await run(m.transport);
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
    const rows = await db.screenOfflineNotice.findMany({ where: { organizationId: o.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.offlineSentAt).toEqual(new Date(T0));
    expect(rows[0]!.failures).toBe(0);
  });

  it('respects the threshold of the clinic', async () => {
    const o = await org({ thresholdMin: 90 });
    await screen(o.id, 60);
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(0);
    now += 40 * MIN;
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });

  it('ignores never-online, unpaired and long-dead screens', async () => {
    const o = await org();
    await screen(o.id, null, { name: 'Ніколи' });
    await screen(o.id, 45, { name: 'Відв’язаний', tokenHash: null });
    await screen(o.id, 60 * 48, { name: 'Давно' });
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(0);
  });

  it('is off without settings or when switched off', async () => {
    const a = await org({ enabled: false });
    await screen(a.id, 45);
    await db.offlineNotifySettings.create({
      data: { organizationId: a.id, enabled: false, updatedBy: 't' },
    });
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(0);
  });

  it.each([['closed'], ['suspended']] as const)('sends nothing for a %s access', async (status) => {
    const o = await org({ status });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(0);
  });

  it.each([['trial'], ['past_due'], [null]] as const)('works for status %s', async (status) => {
    const o = await org({ status });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });

  it('never mixes clinics: each gets its own letter with its own screens', async () => {
    const a = await org();
    const b = await org();
    await screen(a.id, 45, { name: 'Екран-А' });
    await screen(b.id, 45, { name: 'Екран-Б' });
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(2);
    const toA = m.sent.find((x) => x.to === a.users[0]!.email)!;
    const toB = m.sent.find((x) => x.to === b.users[0]!.email)!;
    expect(toA.text).toContain('Екран-А');
    expect(toA.text).not.toContain('Екран-Б');
    expect(toB.text).toContain('Екран-Б');
    expect(toB.text).not.toContain('Екран-А');
  });

  it('escapes the screen name: no link, no line break', async () => {
    const o = await org();
    await screen(o.id, 45, { name: 'http://evil.example\r\nBcc: x@y.z www.evil.example' });
    const m = outbox();
    await run(m.transport);
    const text = m.sent[0]!.text;
    expect(text).not.toContain('://evil');
    expect(text).not.toMatch(/www\.evil/);
    expect(text).not.toMatch(/evil\.example|x@y\.z/);
    expect(m.sent[0]!.subject).not.toMatch(/[\r\n]/);
    expect(text.split('\n').filter((l) => l.startsWith('Bcc:'))).toHaveLength(0);
  });

  it('writes the letter in English when the board starts with English', async () => {
    const o = await org({ lang: 'en' });
    await screen(o.id, 45, { name: 'Door' });
    const m = outbox();
    await run(m.transport);
    expect(m.sent[0]!.subject).toContain('offline');
    expect(m.sent[0]!.text).toContain('Door (45 min)');
  });

  it('lists at most 20 screens and says how many more', async () => {
    const o = await org();
    for (let i = 0; i < 23; i += 1) await screen(o.id, 45, { name: `S${i}` });
    const m = outbox();
    await run(m.transport);
    expect(m.sent[0]!.text).toContain('та ще 3');
  });
});

describe('episodes and recovery', () => {
  it('sends a letter when the screen is back, once', async () => {
    const o = await org();
    const s = await screen(o.id, 45, { name: 'Вхід' });
    const m = outbox();
    await run(m.transport);
    await db.screen.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } });
    now += MIN;
    await run(m.transport);
    await run(m.transport);
    expect(m.sent).toHaveLength(2);
    expect(m.sent[1]!.subject).toContain('знову онлайн');
    expect(m.sent[1]!.text).toContain('Вхід');
  });

  it('a second outage after the recovery is a new episode and gives a new letter', async () => {
    const o = await org();
    const s = await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    await db.screen.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } });
    now += MIN;
    await run(m.transport);
    now += 60 * MIN;
    await run(m.transport);
    expect(m.sent.map((x) => x.subject.includes('знову онлайн'))).toEqual([false, true, false]);
  });

  it('a screen that comes back and goes quiet again before the next run is a new episode too', async () => {
    const o = await org();
    const s = await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    now += 120 * MIN;
    await db.screen.update({ where: { id: s.id }, data: { lastSeenAt: ago(60) } });
    await run(m.transport);
    expect(m.sent).toHaveLength(2);
  });

  it('no recovery letter when nobody was told about the outage', async () => {
    const o = await org();
    await screen(o.id, 10);
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(0);
  });

  it('a stale recovery (the offline letter is over a day old) is not mailed', async () => {
    const o = await org();
    const s = await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    now += 30 * 3_600_000;
    await db.screen.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } });
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });
});

describe('recipients', () => {
  it('defaults to the confirmed owners, not to editors', async () => {
    const o = await org({
      users: [{ role: 'owner' }, { role: 'editor' }, { role: 'admin' }],
    });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent.map((x) => x.to)).toEqual([o.users[0]!.email]);
  });

  it('falls back to administrators when the owner has no confirmed address', async () => {
    const o = await org({ users: [{ role: 'owner', verified: false }, { role: 'admin' }] });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent.map((x) => x.to)).toEqual([o.users[1]!.email]);
  });

  it('sends to the chosen users only', async () => {
    const o = await org({
      users: [{ role: 'owner' }, { role: 'editor' }],
      recipients: 'chosen-editor',
    });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent.map((x) => x.to)).toEqual([o.users[1]!.email]);
  });

  it('a chosen user from another clinic is never mailed', async () => {
    const o = await org();
    const other = await org({ users: [{ role: 'editor' }], enabled: false });
    await db.offlineNotifySettings.update({
      where: { organizationId: o.id },
      data: { recipientIds: [other.users[0]!.id] },
    });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent.map((x) => x.to)).toEqual([o.users[0]!.email]);
  });

  it('claims nothing without any confirmed address, so a later run can still tell', async () => {
    const o = await org({ users: [{ role: 'owner', verified: false }] });
    await screen(o.id, 45);
    const skipped: string[] = [];
    const m = outbox();
    await run(m.transport, { onSkip: (id) => skipped.push(id) });
    expect(m.sent).toHaveLength(0);
    expect(skipped).toEqual([o.id]);
    await db.user.updateMany({
      where: { organizationId: o.id },
      data: { emailVerifiedAt: new Date() },
    });
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });
});

describe('failures and limits', () => {
  it('a failed delivery is retried by the next run, up to 3 times', async () => {
    const o = await org();
    await screen(o.id, 45);
    const boom = () => new MailDeliveryError('ECONNREFUSED');
    const m = outbox(boom(), boom(), boom());
    const errors: unknown[] = [];
    await run(m.transport, { onError: (e) => errors.push(e) });
    await run(m.transport);
    await run(m.transport);
    await run(m.transport);
    expect(errors).toHaveLength(1);
    expect(m.sent).toHaveLength(0);
    const row = await db.screenOfflineNotice.findFirst({ where: { organizationId: o.id } });
    expect(row?.failures).toBe(3);
  });

  it('a temporary failure then success sends once', async () => {
    const o = await org();
    await screen(o.id, 45);
    const m = outbox(new MailDeliveryError('ECONNREFUSED'));
    await run(m.transport);
    await run(m.transport);
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });

  it('caps the letters per clinic per hour', async () => {
    const o = await org();
    const m = outbox();
    for (let i = 0; i < 4; i += 1) {
      const s = await screen(o.id, 45);
      await run(m.transport, { lettersPerHour: 3 });
      await db.screen.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } });
      now += 2 * MIN;
    }
    // 4 outage letters were due; recovery letters count too: nothing beyond 3 in the hour.
    expect(m.sent.length).toBe(3);
    const mailed = m.sent.length;
    now += 61 * MIN;
    await screen(o.id, 45);
    await run(m.transport, { lettersPerHour: 3 });
    expect(m.sent.length).toBeGreaterThan(mailed);
  });

  it('stops at the abort signal', async () => {
    const o = await org();
    await screen(o.id, 45);
    const ac = new AbortController();
    ac.abort();
    const m = outbox();
    await run(m.transport, { signal: ac.signal });
    expect(m.sent).toHaveLength(0);
  });

  it('does not touch a deleted clinic', async () => {
    const o = await org();
    await screen(o.id, 45);
    await db.organization.update({ where: { id: o.id }, data: { deletedAt: new Date() } });
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(0);
  });
});

describe('parallel runs, shutdown and a hung mail server', () => {
  /** Both runs pass the access check together, so both read the screens before either claims. */
  function barrier() {
    const real = createEntitlements({ db, clock: () => now });
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    return {
      async state(...args: Parameters<typeof real.state>) {
        arrived += 1;
        if (arrived >= 2) release();
        await gate;
        return real.state(...args);
      },
    };
  }

  it('two runs at once send one letter for a new episode', async () => {
    const o = await org();
    await screen(o.id, 45);
    const m = outbox();
    const entitlements = barrier();
    await Promise.all([run(m.transport, { entitlements }), run(m.transport, { entitlements })]);
    expect(m.sent).toHaveLength(1);
  });

  it('two runs at once send one letter when an older episode already has a row', async () => {
    const o = await org();
    const s = await screen(o.id, 45);
    await db.screenOfflineNotice.create({
      data: {
        organizationId: o.id,
        screenId: s.id,
        episodeSeenAt: ago(600),
        offlineSentAt: ago(590),
        recoverySentAt: ago(500),
      },
    });
    const m = outbox();
    const entitlements = barrier();
    await Promise.all([run(m.transport, { entitlements }), run(m.transport, { entitlements })]);
    expect(m.sent).toHaveLength(1);
  });

  it('a shutdown after the claim releases it without counting a failure', async () => {
    const o = await org();
    await screen(o.id, 45);
    const ac = new AbortController();
    const cut: MailTransport = {
      async send() {
        ac.abort();
        throw new MailDeliveryError('ECONNRESET');
      },
    };
    await run(cut, { signal: ac.signal });
    const row = await db.screenOfflineNotice.findFirst({ where: { organizationId: o.id } });
    expect(row?.offlineSentAt).toBeNull();
    expect(row?.failures).toBe(0);
    const m = outbox();
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });

  it('a hung server costs one clinic its budget, not the others, and skips its other recipients', async () => {
    const a = await org({
      users: [{ role: 'owner' }, { role: 'editor' }, { role: 'editor' }],
      recipients: 'chosen-editor',
    });
    const b = await org();
    await screen(a.id, 45);
    await screen(b.id, 45);
    const hung = new Set(a.users.filter((u) => u.role === 'editor').map((u) => u.email));
    const attempts: string[] = [];
    const sent: MailMessage[] = [];
    const transport: MailTransport = {
      send(m) {
        attempts.push(m.to);
        if (hung.has(m.to)) return new Promise<void>(() => undefined);
        sent.push(m);
        return Promise.resolve();
      },
    };
    const errors: unknown[] = [];
    await run(transport, { clinicBudgetMs: 150, onError: (e) => errors.push(e) });
    expect(attempts.filter((x) => hung.has(x))).toHaveLength(1);
    expect(sent.map((x) => x.to)).toEqual([b.users[0]!.email]);
    expect(errors).toHaveLength(1);
    const row = await db.screenOfflineNotice.findFirst({ where: { organizationId: a.id } });
    expect(row?.offlineSentAt).toBeNull();
    expect(row?.failures).toBe(1);
  });

  it('a temporary failure ends the turn of the clinic; a refused address does not', async () => {
    const o = await org({
      users: [{ role: 'owner' }, { role: 'editor' }, { role: 'editor' }],
      recipients: 'chosen-editor',
    });
    await screen(o.id, 45);
    const refused = new MailDeliveryError('EENVELOPE', 550, 'RCPT TO');
    const m = outbox(refused);
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
    const p = await org({
      users: [{ role: 'owner' }, { role: 'editor' }, { role: 'editor' }],
      recipients: 'chosen-editor',
    });
    await screen(p.id, 45);
    const n = outbox(new MailDeliveryError('ECONNREFUSED'));
    await run(n.transport, { organizationIds: [p.id] });
    expect(n.sent).toHaveLength(0);
  });

  it('stops taking new clinics when the pass budget is spent', async () => {
    const o = await org();
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport, { passBudgetMs: 0 });
    expect(m.sent).toHaveLength(0);
    await run(m.transport);
    expect(m.sent).toHaveLength(1);
  });

  it('keeps a clinic name from becoming a link or an address in the letter', async () => {
    const o = await org({ name: 'evil.example write to boss@evil.example' });
    await screen(o.id, 45);
    const m = outbox();
    await run(m.transport);
    expect(m.sent[0]!.subject + m.sent[0]!.text).not.toMatch(/evil\.example|@evil/);
  });
});
