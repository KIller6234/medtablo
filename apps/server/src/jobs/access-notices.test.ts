// ДП-9: one letter per threshold, also after a restart; letters on an automatic status change.
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../config.js';
import { createPrisma, type PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { MailDeliveryError, type MailMessage, type MailTransport } from '../mail/index.js';
import { endOfKyivDay, startOfKyivDay } from '../platform/clients/dates.js';
import { AUTO_STATUS_ACTION } from './access-status.js';
import {
  createAccessNotifier,
  msUntilNoticeRun,
  NOTICE_ACTION,
  NOTICE_FAILED_ACTION,
  NOTICE_REFUSED_ACTION,
  registerAccessNotices,
  runAccessNoticeJob,
  type AccessNoticeOptions,
} from './access-notices.js';

let db: PrismaClient;
const orgs: string[] = [];
let seq = 0;
const noon = (day: string) => startOfKyivDay(day).getTime() + 12 * 3_600_000;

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

async function org(
  users: { role: 'owner' | 'admin' | 'editor'; email?: string | null; verified?: boolean }[] = [
    { role: 'owner' },
  ],
): Promise<string> {
  const id = (await db.organization.create({ data: { name: 'Лікарня №1' } })).id;
  orgs.push(id);
  for (const u of users) {
    seq += 1;
    await db.user.create({
      data: {
        organizationId: id,
        login: `notice-${process.pid}-${Date.now()}-${seq}`,
        passwordHash: 'x',
        role: u.role,
        email: u.email === undefined ? `${u.role}${seq}@example.org` : u.email,
        emailVerifiedAt: u.verified === false ? null : new Date(),
      },
    });
  }
  return id;
}
const grant = (
  organizationId: string,
  endsOn: string | null,
  over: Partial<Prisma.EntitlementUncheckedCreateInput> = {},
) =>
  db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 1, branches: 1, users: 3 },
      startsAt: startOfKyivDay('2026-01-01'),
      endsAt: endsOn === null ? null : endOfKyivDay(endsOn),
      kind: endsOn === null ? 'no_subscription' : 'subscription',
      status: 'active',
      createdBy: 'system',
      ...over,
    },
  });
const run = (day: string, transport: MailTransport, extra: Partial<AccessNoticeOptions> = {}) =>
  runAccessNoticeJob({
    db,
    transport,
    clock: () => noon(day),
    graceDays: 7,
    support: { email: 'help@example.org', phone: '+380000000000' },
    cabinetUrl: 'https://board.example.org/organization/',
    pauseMs: 0,
    organizationIds: orgs,
    ...extra,
  });

beforeAll(async () => {
  db = createPrisma();
  await db.$queryRaw`select 1`;
}, 600_000);
const clean = async () => {
  const where = { organizationId: { in: orgs } };
  await db.entitlement.deleteMany({ where });
  await db.auditLog.deleteMany({ where });
  await db.user.deleteMany({ where });
};
beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.organization.deleteMany({ where: { id: { in: orgs } } });
  await db.$disconnect();
});

const moved = (organizationId: string, entityId: string, to: string, day: string) =>
  db.auditLog.create({
    data: {
      organizationId,
      actorType: 'system',
      actor: 'system',
      action: AUTO_STATUS_ACTION,
      entity: 'entitlement',
      entityId,
      after: { status: to },
      createdAt: new Date(noon(day)),
    },
  });

describe('letters before the end', () => {
  it('sends one letter at 14, 7 and 1 day, also over repeated runs', async () => {
    const o = await org();
    await grant(o, '2027-03-20');
    const box = outbox();
    for (const [day, total] of [
      ['2027-03-05', 0],
      ['2027-03-06', 1],
      ['2027-03-07', 1],
      ['2027-03-13', 2],
      ['2027-03-13', 2],
      ['2027-03-19', 3],
      ['2027-03-20', 3],
    ] as const) {
      await run(day, box.transport);
      expect(box.sent, day).toHaveLength(total);
    }
    const [first] = box.sent;
    expect(first).toMatchObject({ kind: 'access_expiry' });
    expect(first!.to).toMatch(/^owner\d+@example\.org$/);
    expect(first!.text).toContain('20.03.2027');
    expect(first!.text).toContain('залишилось днів: 14');
    expect(first!.text).toContain('28.03.2027');
    expect(first!.text).toContain('help@example.org');
    expect(first!.text).toContain('https://board.example.org/organization/');
    const rows = await db.auditLog.findMany({
      where: { organizationId: o, action: NOTICE_ACTION },
    });
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toContain(first!.to);
  });

  it('a new end date brings new letters', async () => {
    const o = await org();
    const e = await grant(o, '2027-03-20');
    const box = outbox();
    await run('2027-03-15', box.transport);
    await db.entitlement.update({
      where: { id: e.id },
      data: { endsAt: endOfKyivDay('2027-04-20') },
    });
    await run('2027-03-15', box.transport);
    expect(box.sent).toHaveLength(1);
    await run('2027-04-15', box.transport);
    expect(box.sent).toHaveLength(2);
  });

  it('writes to verified administrators when the owner has no usable address', async () => {
    const o = await org([
      { role: 'owner', verified: false },
      { role: 'admin', email: 'boss@example.org' },
      { role: 'admin', email: null },
      { role: 'editor' },
    ]);
    await grant(o, '2027-03-20');
    const box = outbox();
    await run('2027-03-19', box.transport);
    expect(box.sent.map((m) => m.to)).toEqual(['boss@example.org']);
  });

  it('skips removed clinics, endless and renewed accesses', async () => {
    const removed = await org();
    await grant(removed, '2027-03-20');
    await db.organization.update({ where: { id: removed }, data: { deletedAt: new Date() } });
    const endless = await org();
    await grant(endless, null);
    const renewed = await org();
    await grant(renewed, '2027-03-20', { status: 'closed' });
    await grant(renewed, '2028-03-20');
    const box = outbox();
    await run('2027-03-19', box.transport);
    expect(box.sent).toHaveLength(0);
  });

  it('a failed delivery is tried again and then sent once; other clients are not held up', async () => {
    await grant(await org(), '2027-03-20');
    await grant(await org(), '2027-03-20');
    const box = outbox(new MailDeliveryError('ECONNECTION'));
    const first = await run('2027-03-19', box.transport);
    expect(first).toMatchObject({ sent: 1, failed: 1, retryable: true });
    const second = await run('2027-03-19', box.transport);
    expect(second).toMatchObject({ sent: 1, failed: 0, retryable: false });
    await run('2027-03-19', box.transport);
    expect(box.sent).toHaveLength(2);
    expect(new Set(box.sent.map((m) => m.to)).size).toBe(2);
  });

  it('two runs at the same moment send one letter', async () => {
    await grant(await org(), '2027-03-20');
    const box = outbox();
    await Promise.all([run('2027-03-19', box.transport), run('2027-03-19', box.transport)]);
    expect(box.sent).toHaveLength(1);
  });
});

describe('letters on an automatic status change', () => {
  it.each([
    ['past_due', 'пільговий період'],
    ['suspended', 'лише для перегляду'],
    ['closed', 'тривоги на табло більше не показуються'],
  ] as const)('tells once about %s', async (status, phrase) => {
    const o = await org();
    const e = await grant(o, '2027-03-01', { status });
    await moved(o, e.id, status, '2027-03-10');
    const box = outbox();
    await run('2027-03-10', box.transport);
    await run('2027-03-11', box.transport);
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.text).toContain(phrase);
  });

  it('is silent about an old change and about a status set by hand', async () => {
    const o = await org();
    const old = await grant(o, '2027-01-01', { status: 'suspended' });
    await moved(o, old.id, 'suspended', '2027-01-09');
    const other = await org();
    await grant(other, '2027-03-01', { status: 'suspended' });
    const box = outbox();
    await run('2027-03-10', box.transport);
    expect(box.sent).toHaveLength(0);
  });
});

describe('schedule', () => {
  it('runs at 09:00 Kyiv', () => {
    const nine = startOfKyivDay('2027-03-10').getTime() + 9 * 3_600_000;
    expect(msUntilNoticeRun(nine - 1000)).toBe(1000);
    expect(msUntilNoticeRun(nine)).toBe(24 * 3_600_000);
  });
});

const actions = async (organizationId: string) =>
  (
    await db.auditLog.findMany({
      where: { organizationId, action: { startsWith: NOTICE_ACTION } },
      orderBy: { createdAt: 'asc' },
    })
  ).map((r) => r.action);

describe('stopping', () => {
  it('stops between letters and marks nothing that was not sent', async () => {
    await grant(await org(), '2027-03-20');
    await grant(await org(), '2027-03-20');
    const stop = new AbortController();
    const box = outbox();
    const transport: MailTransport = {
      async send(m) {
        await box.transport.send(m);
        stop.abort();
      },
    };
    await run('2027-03-19', transport, { signal: stop.signal });
    expect(box.sent).toHaveLength(1);
    await run('2027-03-19', box.transport);
    expect(box.sent).toHaveLength(2);
    expect(new Set(box.sent.map((m) => m.to)).size).toBe(2);
  });

  it('does not wait for a hung server, and the letter is sent by a later run', async () => {
    const o = await org();
    await grant(o, '2027-03-20');
    const stop = new AbortController();
    const hung: MailTransport = {
      send: () => {
        setImmediate(() => stop.abort());
        return new Promise<void>(() => undefined);
      },
    };
    await run('2027-03-19', hung, { signal: stop.signal, abortGraceMs: 20 });
    expect(await actions(o)).toEqual([NOTICE_ACTION, NOTICE_FAILED_ACTION]);
    const box = outbox();
    await run('2027-03-19', box.transport);
    expect(box.sent).toHaveLength(1);
  });
});

describe('limits of a pass', () => {
  it('writes nothing about an access that ended long ago', async () => {
    const o = await org();
    const e = await grant(o, '2027-01-01', { status: 'suspended' });
    await moved(o, e.id, 'suspended', '2027-03-10');
    const box = outbox();
    await run('2027-03-10', box.transport);
    expect(box.sent).toHaveLength(0);
  });

  it('a refused address (5xx) is not tried again', async () => {
    const o = await org();
    await grant(o, '2027-03-20');
    const box = outbox(new MailDeliveryError('EENVELOPE', 550, 'RCPT TO'));
    expect(await run('2027-03-19', box.transport)).toMatchObject({ failed: 1, retryable: false });
    expect(await run('2027-03-19', box.transport)).toMatchObject({ sent: 0, failed: 0 });
    expect(await actions(o)).toContain(NOTICE_REFUSED_ACTION);
  });

  it.each([
    ['the sender', new MailDeliveryError('EENVELOPE', 550, 'MAIL FROM')],
    ['the message', new MailDeliveryError('EMESSAGE', 554, 'DATA')],
    ['our quota', new MailDeliveryError('EENVELOPE', 552, 'MAIL FROM')],
  ])('a refusal of %s ends the pass and loses no letter', async (_name, error) => {
    await grant(await org(), '2027-03-20');
    await grant(await org(), '2027-03-20');
    const send = vi.fn().mockRejectedValue(error);
    expect(await run('2027-03-19', { send })).toMatchObject({ failed: 1, retryable: false });
    expect(send).toHaveBeenCalledTimes(1);
    const box = outbox();
    await run('2027-03-19', box.transport);
    expect(box.sent).toHaveLength(2);
  });

  it('a wrong password of our own (535) loses no letter', async () => {
    await grant(await org(), '2027-03-20');
    const box = outbox(new MailDeliveryError('EAUTH', 535));
    await run('2027-03-19', box.transport);
    await run('2027-03-19', box.transport);
    expect(box.sent).toHaveLength(1);
  });

  it('stops trying one letter after 5 failures a day', async () => {
    await grant(await org(), '2027-03-20');
    const send = vi.fn().mockRejectedValue(new MailDeliveryError('ECONNECTION'));
    for (let i = 0; i < 8; i += 1) await run('2027-03-18', { send });
    expect(send).toHaveBeenCalledTimes(5);
    await run('2027-03-20', { send });
    expect(send).toHaveBeenCalledTimes(6);
  });

  it('ends the pass on a 4xx and pauses between letters', async () => {
    await grant(await org(), '2027-03-20');
    await grant(await org(), '2027-03-20');
    await grant(await org(), '2027-03-20');
    const send = vi.fn().mockRejectedValue(new MailDeliveryError('EENVELOPE', 451));
    expect(await run('2027-03-19', { send })).toMatchObject({ failed: 1, retryable: true });
    expect(send).toHaveBeenCalledTimes(1);
    const sleep = vi.fn().mockResolvedValue(undefined);
    await run('2027-03-19', outbox().transport, { pauseMs: 1500, sleep });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1500, 1500]);
  });

  it('counts and reports a clinic nobody can be written to', async () => {
    const o = await org([{ role: 'owner', verified: false }]);
    await grant(o, '2027-03-20');
    const onSkip = vi.fn();
    expect(await run('2027-03-19', outbox().transport, { onSkip })).toMatchObject({ skipped: 1 });
    expect(onSkip).toHaveBeenCalledWith(o);
  });
});

describe('a status set by hand', () => {
  const notifier = (transport: MailTransport) =>
    createAccessNotifier({ db, transport, graceDays: 7, clock: () => noon('2027-03-10') });

  it.each([
    ['suspended', 'лише для перегляду'],
    ['closed', 'тривоги на табло більше не показуються'],
    ['past_due', 'пільговий період'],
  ] as const)('writes about %s', async (status, phrase) => {
    const o = await org();
    const e = await grant(o, '2027-06-01', { status });
    const box = outbox();
    const n = notifier(box.transport);
    n.statusChanged(o, e.id);
    await n.idle();
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]!.text).toContain(phrase);
    expect(box.sent[0]!.text).not.toContain('закінчився');
    expect(await box.sent[0]!.retry!.stillWanted!()).toBe(true);
    await db.entitlement.update({ where: { id: e.id }, data: { status: 'active' } });
    expect(await box.sent[0]!.retry!.stillWanted!()).toBe(false);
    expect(await actions(o)).toEqual([NOTICE_ACTION]);
  });

  it('is silent about a reopened access and survives a failing server', async () => {
    const o = await org();
    const e = await grant(o, '2027-06-01');
    const box = outbox();
    const n = notifier(box.transport);
    n.statusChanged(o, e.id);
    await n.idle();
    expect(box.sent).toHaveLength(0);
    await db.entitlement.update({ where: { id: e.id }, data: { status: 'closed' } });
    const failing = notifier({
      send: vi.fn().mockRejectedValue(new MailDeliveryError('EAUTH', 535)),
    });
    failing.statusChanged(o, e.id);
    await failing.idle();
    expect(await actions(o)).toEqual([NOTICE_FAILED_ACTION]);
  });
});

describe('daylight saving', () => {
  it.each([
    ['2027-03-28', Date.UTC(2027, 2, 28, 6)],
    ['2027-10-31', Date.UTC(2027, 9, 31, 7)],
  ])('09:00 on the wall clock of %s', (day, nine) => {
    const before = startOfKyivDay(day).getTime();
    expect(before + msUntilNoticeRun(before)).toBe(nine);
  });
});

describe('the schedule', () => {
  const OK = { sent: 0, failed: 0, skipped: 0, retryable: false };
  const start = async (smtp: boolean, run: (o: AccessNoticeOptions) => Promise<typeof OK>) => {
    const app = Fastify();
    const config = {
      nodeEnv: 'production',
      isProduction: true,
      smtp: smtp ? { host: 'mail.example.org', port: 465, from: 'a@example.org' } : undefined,
    } as unknown as Config;
    registerAccessNotices(app, { config, db, transport: outbox().transport, run });
    await app.ready();
    return app;
  };
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is off in production without SMTP', async () => {
    const run = vi.fn(async () => OK);
    const app = await start(false, run);
    await vi.advanceTimersByTimeAsync(48 * 3_600_000);
    expect(run).not.toHaveBeenCalled();
    await app.close();
  });

  it('picks up an SMTP server that is set while it runs (СА-12), without a restart', async () => {
    const run = vi.fn(async () => OK);
    let available = false;
    const app = Fastify();
    const config = { nodeEnv: 'production', isProduction: true } as unknown as Config;
    registerAccessNotices(app, {
      config,
      db,
      transport: outbox().transport,
      run,
      smtpAvailable: () => available,
    });
    await app.ready();
    await vi.advanceTimersByTimeAsync(26 * 3_600_000);
    expect(run).not.toHaveBeenCalled();
    available = true;
    await vi.advanceTimersByTimeAsync(26 * 3_600_000);
    expect(run).toHaveBeenCalled();
    await app.close();
  });

  it('runs after the start, again an hour after a temporary failure, and stops with the app', async () => {
    const results = [{ ...OK, failed: 1, retryable: true }];
    const signals: AbortSignal[] = [];
    const run = vi.fn(async (o: AccessNoticeOptions) => {
      signals.push(o.signal!);
      return results.shift() ?? OK;
    });
    const app = await start(true, run);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
    await app.close();
    expect(signals[0]!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(48 * 3_600_000);
    expect(run).toHaveBeenCalledTimes(2);
  });
});
