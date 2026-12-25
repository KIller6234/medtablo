import {
  BUILTIN_STRINGS,
  NO_ALERT,
  playerStateSchema,
  type ScreenTemplate,
} from '@medtablo/shared';
import type { Entitlements } from '../platform/entitlements/index.js';
import { gateAlertsByAccess } from './alert-gate.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildPlayerState, stateScopeKey } from './player-state.js';
import { invalidateEntitlements } from '../platform/entitlements/index.js';
import { errCode, makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-state' });
}, 600_000);
beforeEach(async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await wipeLanguages();
  await k.reset();
});
afterAll(async () => {
  await wipeLanguages();
  await k.db.doctor.deleteMany({ where: { organizationId: { in: [k.ids.org, k.ids.other] } } });
  await k.close();
});

const wipeLanguages = async () => {
  const where = { organizationId: { in: [k.ids.org, k.ids.other] } };
  await k.db.settings.deleteMany({ where });
  await k.db.language.deleteMany({ where });
};
/** Settings row with the chosen rotation (the default is uk + en). */
const rotate = (langs: string[], seconds = 15, organizationId = k.ids.org) =>
  k.db.settings.create({
    data: { organizationId, langRotation: { langs, seconds }, alerts: {}, queue: {} },
  });
const state = (token?: string) =>
  k.player('GET', '/api/player/state', token ? { token, bumpFirst: true } : {});
const hours = ['08:00–14:00', '', '', '', ''];
async function doctor(floorId: string, name: string, organizationId = k.ids.org, sortOrder = 0) {
  await k.db.doctor.create({
    data: { organizationId, floorId, spec: 'Терапевт', name, cabinet: '101', hours, sortOrder },
  });
}

describe('GET /api/player/state', () => {
  it('needs a screen token (none, garbage, session cookie)', async () => {
    expect((await state()).statusCode).toBe(401);
    const bad = await state(`st_${'a'.repeat(43)}`);
    expect(bad.statusCode).toBe(401);
    expect(errCode(bad)).toBe('invalid_screen_token');
    const cookie = await k.login('admin');
    const viaCookie = await k.app.inject({
      method: 'GET',
      url: '/api/player/state',
      headers: { cookie },
    });
    expect(viaCookie.statusCode).toBe(401);
  });

  it('returns only the doctors of the screen floor, with an allow-listed shape', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f1, 'Перший', k.ids.org, 1);
    await doctor(f1, 'Другий', k.ids.org, 0);
    await doctor(f2, 'Інший поверх');
    const s = await k.pairScreen('Тест', f1);
    const r = await state(s.token);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const body = playerStateSchema.parse(r.json());
    expect(body.floor).toEqual({ number: 1, name: '', shelter: '' });
    expect(body.doctors.map((d) => d.name)).toEqual(['Другий', 'Перший']);
    expect(body.doctors[0]!.floorNumber).toBe(1);
    expect(body.organization.name).toBe('scr-state clinic');
    const text = r.body;
    expect(text).not.toContain(k.ids.org);
    expect(text).not.toContain(f1);
    expect(text).not.toContain(f2);
    expect(text).not.toContain('Інший поверх');
    expect(text).not.toMatch(/organizationId|tokenHash|translations/);
  });

  it('carries the shelter address of the floor (line breaks kept), never of another floor', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await k.db.floor.update({ where: { id: f1 }, data: { shelter: 'Підвал\nвхід з двору' } });
    await k.db.floor.update({ where: { id: f2 }, data: { shelter: 'ІНШЕ УКРИТТЯ' } });
    const s = await k.pairScreen('Тест', f1);
    const r = await state(s.token);
    expect(playerStateSchema.parse(r.json()).floor?.shelter).toBe('Підвал\nвхід з двору');
    expect(r.body).not.toContain('ІНШЕ УКРИТТЯ');
  });

  it('a screen without a floor gets all floors, ordered by floor then order', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f2, 'B2', k.ids.org, 0);
    await doctor(f1, 'A1', k.ids.org, 5);
    const s = await k.pairScreen('Усі', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.floor).toBeNull();
    expect(body.doctors.map((d) => [d.floorNumber, d.name])).toEqual([
      [1, 'A1'],
      [2, 'B2'],
    ]);
  });

  it('never shows another organization', async () => {
    const f1 = await k.floor(1);
    const foreign = await k.floor(1, k.ids.other);
    await doctor(foreign, 'Чужий', k.ids.other);
    await doctor(f1, 'Свій');
    const s = await k.pairScreen('Усі', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.doctors.map((d) => d.name)).toEqual(['Свій']);
  });

  it('follows a floor change made in the admin at the next call', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f1, 'Одиниця');
    await doctor(f2, 'Двійка');
    const s = await k.pairScreen('Тест', f1);
    expect(playerStateSchema.parse((await state(s.token)).json()).doctors[0]!.name).toBe('Одиниця');
    expect(
      (await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: f2 })).statusCode,
    ).toBe(200);
    expect(playerStateSchema.parse((await state(s.token)).json()).doctors[0]!.name).toBe('Двійка');
  });

  it('a floor screen ignores a same-numbered floor and its doctors in another organization', async () => {
    const mine = await k.floor(1);
    const foreign = await k.floor(1, k.ids.other);
    await doctor(mine, 'Свій');
    await doctor(foreign, 'Чужий', k.ids.other);
    const s = await k.pairScreen('Поверх 1', mine);
    const r = await state(s.token);
    expect(playerStateSchema.parse(r.json()).doctors.map((d) => d.name)).toEqual(['Свій']);
    expect(r.body).not.toContain('Чужий');
  });

  it('orders an all-floors screen by floor NUMBER (not creation order or text), then sortOrder', async () => {
    const f10 = await k.floor(10);
    const f2 = await k.floor(2);
    const f1 = await k.floor(1);
    await doctor(f10, 'D10', k.ids.org, 0);
    await doctor(f2, 'D2b', k.ids.org, 1);
    await doctor(f1, 'D1', k.ids.org, 0);
    await doctor(f2, 'D2a', k.ids.org, 0);
    const s = await k.pairScreen('Усі', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.doctors.map((d) => d.name)).toEqual(['D1', 'D2a', 'D2b', 'D10']);
  });

  it('switches mode both ways at the next call: floor -> all floors -> another floor', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f1, 'Одиниця');
    await doctor(f2, 'Двійка');
    const s = await k.pairScreen('Тест', f1);
    const names = async () => {
      const b = playerStateSchema.parse((await state(s.token)).json());
      return { floor: b.floor?.number ?? null, names: b.doctors.map((d) => d.name) };
    };
    expect(await names()).toEqual({ floor: 1, names: ['Одиниця'] });
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: null });
    expect(await names()).toEqual({ floor: null, names: ['Одиниця', 'Двійка'] });
    await k.call('PATCH', `/api/screens/${s.id}`, 'admin', { floorId: f2 });
    expect(await names()).toEqual({ floor: 2, names: ['Двійка'] });
  });

  it('a floor with a bound screen cannot be deleted, and the screen keeps working', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Одиниця');
    const s = await k.pairScreen('Тест', f1);
    const del = await k.call('DELETE', `/api/floors/${f1}`, 'admin');
    expect(del.statusCode).toBe(409);
    expect(errCode(del)).toBe('floor_in_use');
    expect((await state(s.token)).statusCode).toBe(200);
  });

  it('a floor screen with no doctors gets an empty list, not all floors', async () => {
    const f1 = await k.floor(1);
    const f2 = await k.floor(2);
    await doctor(f2, 'Двійка');
    const s = await k.pairScreen('Порожній', f1);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.floor).toEqual({ number: 1, name: '', shelter: '' });
    expect(body.doctors).toEqual([]);
  });

  it('is rate limited per token: 120 per minute (ADR 0012), then 429', async () => {
    const s = await k.pairScreen();
    const codes: number[] = [];
    for (let i = 0; i < 125; i++) codes.push((await state(s.token)).statusCode);
    expect(codes.slice(0, 120).every((c) => c === 200)).toBe(true);
    expect(codes.slice(120)).toEqual([429, 429, 429, 429, 429]);
  });

  it('a revoked screen gets 401', async () => {
    const s = await k.pairScreen();
    expect((await k.call('DELETE', `/api/screens/${s.id}`, 'admin')).statusCode).toBeLessThan(300);
    expect((await state(s.token)).statusCode).toBe(401);
  });
});

describe('GET /api/player/state: languages', () => {
  const lang = (code: string, extra: Record<string, unknown> = {}, org = k.ids.org) =>
    k.db.language.create({ data: { organizationId: org, code, name: code, ...extra } });

  it('always starts with a synthetic uk, even with no language rows at all', async () => {
    const s = await k.pairScreen('Т', null);
    expect(playerStateSchema.parse((await state(s.token)).json()).languages).toEqual([
      { code: 'uk', name: 'Українська', strings: {} },
    ]);
  });

  it('puts uk first and adds the synthetic one when only other languages exist', async () => {
    await lang('en', { name: 'English' });
    const s = await k.pairScreen('Т', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.languages.map((l) => l.code)).toEqual(['uk', 'en']);
  });

  it('with 35 languages and 29 chosen the stored uk row (and its overrides) is never cut off', async () => {
    await lang('uk', { name: 'Українська', builtin: true, strings: { none: 'Не приймає' } });
    const codes = Array.from({ length: 35 }, (_, i) =>
      String.fromCharCode(97 + (i % 26), 98 + Math.floor(i / 26)),
    );
    for (const c of codes) await lang(c);
    await rotate(codes.slice(0, 29));
    const s = await k.pairScreen('Т', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.languages).toHaveLength(30);
    expect(body.languages[0]).toMatchObject({ code: 'uk', strings: { none: 'Не приймає' } });
  });

  it('drops invalid rows (long name, legacy code) instead of failing the whole state', async () => {
    await lang('en', { name: 'English' });
    await lang('de', { name: 'D'.repeat(81) });
    await lang('pl', { name: 'Polski', strings: { doctor: 'x'.repeat(501) } });
    await k.db
      .$executeRawUnsafe(
        `INSERT INTO "Language"("id","organizationId","code","name","updatedAt") VALUES ('legacy-bad', '${k.ids.org}', 'Deutsch!', 'Bad', now())`,
      )
      .catch(() => undefined); // refused by the DB CHECK on a migrated database: fine either way
    const s = await k.pairScreen('Т', null);
    const r = await state(s.token);
    expect(r.statusCode).toBe(200);
    expect(playerStateSchema.parse(r.json()).languages.map((l) => l.code)).toEqual(['uk', 'en']);
  });

  it('a legacy row that survived the NOT VALID code check (bad pattern, 36 chars, upper case) is dropped, state stays 200', async () => {
    await lang('en', { name: 'English' });
    // Simulate a database migrated with NOT VALID: the legacy rows exist, new ones are refused.
    await k.db.$executeRawUnsafe('ALTER TABLE "Language" DROP CONSTRAINT "Language_code_check"');
    try {
      for (const [id, code] of [
        ['lg1', '!!'],
        ['lg2', 'a'.repeat(36)],
        ['lg3', 'CS'],
        ['lg4', 'Deutsch!'],
      ]) {
        await k.db.$executeRawUnsafe(
          `INSERT INTO "Language"("id","organizationId","code","name","updatedAt") VALUES ('${id}', '${k.ids.org}', '${code}', 'Legacy', now())`,
        );
      }
      const s = await k.pairScreen('Т', null);
      const r = await state(s.token);
      expect(r.statusCode).toBe(200);
      expect(playerStateSchema.parse(r.json()).languages.map((l) => l.code)).toEqual(['uk', 'en']);
    } finally {
      await wipeLanguages();
      await k.db.$executeRawUnsafe(
        `ALTER TABLE "Language" ADD CONSTRAINT "Language_code_check" CHECK ("code" ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' AND length("code") <= 35) NOT VALID`,
      );
    }
  });

  it('sends enabled languages, Ukrainian first, known string keys only', async () => {
    await lang('en', { name: 'English', strings: { doctor: 'Physician', schedule: 'junk' } });
    await lang('de', { name: 'Deutsch', strings: { doctor: 'Arzt', name: '' } });
    await lang('fr', { name: 'Français', enabled: false, strings: { doctor: 'Médecin' } });
    await lang('uk', { name: 'Українська', builtin: true, strings: BUILTIN_STRINGS.uk });
    await lang('pl', { name: 'Polski' }, k.ids.other);
    await rotate(['uk', 'en', 'de', 'fr']);
    const s = await k.pairScreen('Т', null);
    const body = playerStateSchema.parse((await state(s.token)).json());
    expect(body.languages.map((l) => l.code)).toEqual(['uk', 'en', 'de']);
    expect(body.languages[1]!.strings).toEqual({ doctor: 'Physician' });
    expect(body.languages[2]!.strings).toEqual({ doctor: 'Arzt' });
    // Everything but the texts of the site widget (ADR 0040).
    expect(body.languages[0]!.strings).toEqual(
      Object.fromEntries(
        Object.entries(BUILTIN_STRINGS.uk).filter(([key]) => !key.startsWith('widget')),
      ),
    );
    expect(JSON.stringify(body)).not.toContain('junk');
  });

  it('keeps the state small: all built-in strings of 5 languages stay far below 50 KB', async () => {
    for (const code of ['uk', 'en', 'de', 'pl', 'cs']) {
      await lang(code, { strings: BUILTIN_STRINGS.uk });
    }
    await rotate(['uk', 'en', 'de', 'pl', 'cs']);
    const s = await k.pairScreen('Т', null);
    const { body } = await state(s.token);
    expect(body.length).toBeLessThan(11_000);
    // Texts of the site widget (ADR 0040) are no business of a screen.
    expect(body).not.toMatch(/"widget[A-Z]/);
  });
});

describe('closed access in the state (ДП-4, ADR 0021)', () => {
  const reader = (closed: boolean) => ({
    playerAlert: async () => ({ ...NO_ALERT }),
    accessClosed: async () => closed,
  });
  const calls = [
    { ticket: 'A1', cabinet: '101' },
    { ticket: 'B2', cabinet: '999' },
  ];
  const queueCalls: { filter: { cabinets: Set<string> } | null }[] = [];
  const queueReader = {
    playerQueue: (_org: string, filter: { cabinets: Set<string> } | null) => {
      queueCalls.push({ filter });
      return { ok: true, updatedAt: '2026-12-09T10:00:00.000Z', calls };
    },
  };
  const build = (alerts?: ReturnType<typeof reader>, floorId: string | null = null) =>
    buildPlayerState(
      k.db,
      { organizationId: k.ids.org, floorId },
      Date.now(),
      undefined,
      alerts,
      queueReader,
    );
  beforeEach(() => {
    queueCalls.length = 0;
  });

  it('the queue block: an open client gets it, a closed one never (all floors and one floor)', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Лікар');
    for (const floorId of [null, f1]) {
      queueCalls.length = 0;
      const open = await build(reader(false), floorId);
      expect(open.queue?.calls).toHaveLength(2);
      expect(queueCalls).toHaveLength(1);
      if (floorId) expect([...queueCalls[0]!.filter!.cabinets]).toEqual(['101']);
      else expect(queueCalls[0]!.filter).toBeNull();
      queueCalls.length = 0;
      const closed = await build(reader(true), floorId);
      expect(closed.queue).toBeUndefined();
      expect(closed.doctors).toEqual([]);
      expect(queueCalls).toEqual([]);
    }
  });

  it('a closed client: closed flag, no doctors, no queue; schedule data is not sent', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Прихований');
    const body = playerStateSchema.parse(await build(reader(true)));
    expect(body.closed).toBe(true);
    expect(body.doctors).toEqual([]);
    expect(body.queue).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('Прихований');
  });

  it('an open client (or no reader, or a failing one) has no closed key and keeps the doctors', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Видимий');
    const failing = {
      playerAlert: async () => ({ ...NO_ALERT }),
      accessClosed: async (): Promise<boolean> => {
        throw new Error('boom');
      },
    };
    for (const r of [reader(false), failing, undefined]) {
      const body = await build(r);
      expect('closed' in body).toBe(false);
      expect(body.doctors.map((d) => d.name)).toEqual(['Видимий']);
    }
  });
});

describe('support contact on the closed screen (R1.2)', () => {
  const support = { email: 'help@example.org', phone: '+380441234567' };
  const reader = (closed: boolean, contact?: { email?: string; phone?: string }) => ({
    playerAlert: async () => ({ ...NO_ALERT }),
    accessClosed: async () => closed,
    ...(contact ? { support: contact } : {}),
  });
  const build = (alerts: ReturnType<typeof reader>) =>
    buildPlayerState(
      k.db,
      { organizationId: k.ids.org, floorId: null },
      Date.now(),
      undefined,
      alerts,
    );

  it('a closed client gets the configured contact, in the schema shape', async () => {
    const body = playerStateSchema.parse(await build(reader(true, support)));
    expect(body.support).toEqual(support);
  });

  it('only the configured part is sent', async () => {
    const body = playerStateSchema.parse(await build(reader(true, { email: 'a@b.example' })));
    expect(body.support).toEqual({ email: 'a@b.example' });
  });

  it('no contact configured: no key at all', async () => {
    expect('support' in (await build(reader(true)))).toBe(false);
  });

  it('an open client never gets it, even when configured', async () => {
    expect('support' in (await build(reader(false, support)))).toBe(false);
  });

  it('a not-started access after a closed one is an open board with its schedule (R1.3)', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Видимий');
    const body = await build(reader(false, support));
    expect('closed' in body).toBe(false);
    expect(body.doctors.map((d) => d.name)).toEqual(['Видимий']);
  });
});

describe('GET /api/player/state of a closed client (through the app)', () => {
  afterEach(async () => {
    await k.db.entitlement.deleteMany({ where: { organizationId: k.ids.org } });
    invalidateEntitlements(k.ids.org);
  });

  it('closed: the flag, no doctors, no queue, no alert; an open access has none of it', async () => {
    const f1 = await k.floor(1);
    await doctor(f1, 'Лікар закритого');
    const s = await k.pairScreen('Табло', f1);
    const open = playerStateSchema.parse((await state(s.token)).json());
    expect('closed' in open).toBe(false);
    expect(open.doctors).toHaveLength(1);

    await k.db.entitlement.create({
      data: {
        organizationId: k.ids.org,
        productCode: 'medical',
        limits: { screens: 5, branches: 5, users: 5 },
        startsAt: new Date(Date.now() - 90 * 86_400_000),
        endsAt: new Date(Date.now() - 30 * 86_400_000),
        status: 'closed',
        createdBy: 'system',
      },
    });
    invalidateEntitlements(k.ids.org);
    const res = await state(s.token);
    const body = playerStateSchema.parse(res.json());
    expect(body.closed).toBe(true);
    expect(body.doctors).toEqual([]);
    expect(body.queue).toBeUndefined();
    expect(body.alert).toMatchObject({ level: 'none', clearedAt: null });
    expect(res.body).not.toContain('Лікар закритого');
  });
});

describe('closed access of a sector product (ADR 0021, 0056)', () => {
  const RED = { ...NO_ALERT, level: 'red' as const, since: '2026-12-09T10:00:00.000Z' };
  /** The real gate over a fake status per product; the alert source is always red. */
  const gate = (status: Record<string, string>) =>
    gateAlertsByAccess({ playerAlert: async () => RED }, {
      state: async (_org: string, product: string) => ({ status: status[product] ?? 'none' }),
    } as unknown as Entitlements);
  const build = (template: ScreenTemplate, status: Record<string, string>) =>
    buildPlayerState(
      k.db,
      { organizationId: k.ids.org, floorId: null, template },
      Date.now(),
      undefined,
      gate(status),
    );

  it.each(['education', 'sport', 'culture', 'transport'] as const)(
    '%s alone, closed: "access ended", no alert, no board block',
    async (template) => {
      const body = playerStateSchema.parse(await build(template, { [template]: 'closed' }));
      expect(body.closed).toBe(true);
      expect(body.alert?.level).toBe('none');
      for (const key of ['edu', 'sport', 'culture', 'transport'] as const) {
        expect(key in body).toBe(false);
      }
    },
  );

  it.each(['education', 'sport', 'culture', 'transport'] as const)(
    '%s: trial, active, past_due and suspended keep the alert and the board',
    async (template) => {
      for (const status of ['trial', 'active', 'past_due', 'suspended']) {
        const body = playerStateSchema.parse(await build(template, { [template]: status }));
        expect('closed' in body).toBe(false);
        expect(body.alert?.level).toBe('red');
      }
    },
  );

  it('medical (regression): closed ends the board, any other status keeps the alert', async () => {
    expect((await build('medical', { medical: 'closed' })).closed).toBe(true);
    const open = await build('medical', { medical: 'active' });
    expect('closed' in open).toBe(false);
    expect(open.alert?.level).toBe('red');
  });

  it('a clinic with a closed medical access and an open education one: each board follows its own product', async () => {
    const status = { medical: 'closed', education: 'active' };
    expect((await build('medical', status)).closed).toBe(true);
    const edu = await build('education', status);
    expect('closed' in edu).toBe(false);
    expect(edu.alert?.level).toBe('red');
  });
});

describe('the cache key of an all-corpuses board', () => {
  const base = { template: 'education' as const, floorId: null, eduGroupId: null };
  it('does not depend on the branch of the screen: such boards share one entry', () => {
    const key = (branchId: string | null, all: boolean) =>
      stateScopeKey({ ...base, branchId, eduAllBranches: all } as Parameters<
        typeof stateScopeKey
      >[0]);
    expect(key('b1', true)).toBe(key('b2', true));
    expect(key(null, true)).toBe(key('b1', true));
    expect(key('b1', false)).not.toBe(key('b2', false));
    expect(key('b1', true)).not.toBe(key('b1', false));
  });
});
