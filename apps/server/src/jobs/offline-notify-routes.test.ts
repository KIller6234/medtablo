// КК-5 (ADR 0046): the cabinet settings of the letters about offline screens.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';

let k: Kit;
const URL = '/api/offline-notify';
const orgs = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const userId = async (login: string) =>
  (await k.db.user.findFirstOrThrow({ where: { login: `onr-${login}` } })).id;
const view = async (who = 'admin') =>
  (await k.call('GET', URL, who)).json() as {
    settings: { enabled: boolean; thresholdMin: number; recipientIds: string[] };
    candidates: { id: string; login: string }[];
    mailConfigured: boolean;
  };

beforeAll(async () => {
  k = await makeKit({ prefix: 'onr', logLevel: 'info' });
  for (const who of ['admin', 'admin2', 'editor', 'other']) {
    await k.db.user.updateMany({
      where: { login: `onr-${who}` },
      data: { email: `onr-${who}@example.org`, emailVerifiedAt: new Date() },
    });
  }
}, 600_000);
beforeEach(async () => {
  await k.db.offlineNotifySettings.deleteMany({ where: orgs() });
});
afterAll(async () => {
  await k.db.offlineNotifySettings.deleteMany({ where: orgs() });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});

describe('who may', () => {
  it('administrators only, reading included: anonymous 401, editor and viewer 403', async () => {
    for (const method of ['GET', 'PUT'] as const) {
      expect((await k.call(method, URL, undefined, {})).statusCode, `${method} anon`).toBe(401);
      for (const who of ['editor', 'viewer']) {
        expect((await k.call(method, URL, who, {})).statusCode, `${method} ${who}`).toBe(403);
      }
    }
    expect((await k.call('GET', URL, 'admin')).statusCode).toBe(200);
  });
});

describe('database', () => {
  it('refuses a threshold out of range and too many recipients on its own', async () => {
    const base = { organizationId: k.ids.org, updatedBy: 'x' };
    await expect(
      k.db.offlineNotifySettings.create({ data: { ...base, thresholdMin: 14 } }),
    ).rejects.toThrow();
    await expect(
      k.db.offlineNotifySettings.create({
        data: { ...base, recipientIds: Array.from({ length: 11 }, (_, i) => `u${i}`) },
      }),
    ).rejects.toThrow();
  });
});

describe('read', () => {
  it('is off by default with a 30 minute threshold, and lists only users with a confirmed address', async () => {
    const v = await view();
    expect(v.settings).toEqual({ enabled: false, thresholdMin: 30, recipientIds: [] });
    expect(v.mailConfigured).toBe(false);
    expect(v.candidates.map((c) => c.login).sort()).toEqual([
      'onr-admin',
      'onr-admin2',
      'onr-editor',
    ]);
    // No address is ever sent to the browser.
    expect(JSON.stringify(v)).not.toContain('@');
  });
});

describe('save', () => {
  it('saves, updates in place (one row) and journals counts but no address', async () => {
    const editor = await userId('editor');
    const body = { enabled: true, thresholdMin: 60, recipientIds: [editor] };
    expect((await k.call('PUT', URL, 'admin', body)).statusCode).toBe(200);
    expect(
      (await k.call('PUT', URL, 'admin', { ...body, thresholdMin: 45, recipientIds: [] }))
        .statusCode,
    ).toBe(200);
    expect(await k.db.offlineNotifySettings.count({ where: orgs() })).toBe(1);
    expect((await view()).settings).toEqual({ enabled: true, thresholdMin: 45, recipientIds: [] });
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: 'offlinenotify.update' },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.details).toMatchObject({ enabled: true, thresholdMin: 60, recipients: 1 });
    expect(JSON.stringify(rows)).not.toContain('@');
  });

  it('refuses a threshold out of 15..240, an unknown field and a bad type', async () => {
    for (const body of [
      { enabled: true, thresholdMin: 14, recipientIds: [] },
      { enabled: true, thresholdMin: 241, recipientIds: [] },
      { enabled: true, thresholdMin: 30.5, recipientIds: [] },
      { enabled: 'yes', thresholdMin: 30, recipientIds: [] },
      { enabled: true, thresholdMin: 30, recipientIds: [], extra: 1 },
      { enabled: true, thresholdMin: 30 },
      {
        enabled: true,
        thresholdMin: 30,
        recipientIds: Array.from({ length: 11 }, (_, i) => `u${i}`),
      },
    ]) {
      expect((await k.call('PUT', URL, 'admin', body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(await k.db.offlineNotifySettings.count({ where: orgs() })).toBe(0);
  });

  it('refuses a recipient of another clinic, an unknown id and an unconfirmed address', async () => {
    const other = await userId('other');
    const viewer = await userId('viewer'); // no confirmed address
    for (const id of [other, viewer, 'no-such-user']) {
      const res = await k.call('PUT', URL, 'admin', {
        enabled: true,
        thresholdMin: 30,
        recipientIds: [id],
      });
      expect(res.statusCode, id).toBe(400);
      expect(errCode(res)).toBe('invalid_recipients');
    }
    expect(await k.db.offlineNotifySettings.count({ where: orgs() })).toBe(0);
  });

  it('keeps clinics apart', async () => {
    await k.call('PUT', URL, 'admin', { enabled: true, thresholdMin: 90, recipientIds: [] });
    await k.call('PUT', URL, 'other', { enabled: false, thresholdMin: 20, recipientIds: [] });
    expect((await view('admin')).settings.thresholdMin).toBe(90);
    expect((await view('other')).settings.thresholdMin).toBe(20);
    expect(await k.db.offlineNotifySettings.count({ where: orgs() })).toBe(2);
  });

  it('drops an unconfirmed or removed recipient from the read view', async () => {
    const editor = await userId('editor');
    await k.call('PUT', URL, 'admin', { enabled: true, thresholdMin: 30, recipientIds: [editor] });
    await k.db.user.update({ where: { id: editor }, data: { emailVerifiedAt: null } });
    expect((await view()).settings.recipientIds).toEqual([]);
    await k.db.user.update({ where: { id: editor }, data: { emailVerifiedAt: new Date() } });
  });
});
