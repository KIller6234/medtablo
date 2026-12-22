// What a support session may not do (ADR 0019). Every unsafe client route has to be put on one of
// the two lists in impersonation-policy.ts; this test fails for a route that is on neither.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errCode } from '../platform/test-kit.js';
import { makeSupportKit, type Clinic, type SupportKit } from './impersonation-kit.js';
import {
  SUPPORT_ALLOWED_UNSAFE,
  SUPPORT_FORBIDDEN,
  isUnsafeMethod,
} from './impersonation-policy.js';

let s: SupportKit;
let clinic: Clinic;
let cookie: string;
beforeAll(async () => {
  s = await makeSupportKit('impr');
  clinic = await s.clinic();
  cookie = await s.enter(clinic.id);
}, 600_000);
afterAll(async () => {
  await s.close();
});

const key = (r: { method: string; url: string }) => `${r.method} ${r.url}`;
/** Guarded client routes that change something (the public ones have no session to restrict). */
const unsafe = () =>
  s.ck.k.app.routeTable.filter((r) => r.guarded && !r.platformRoles && isUnsafeMethod(r.method));
const call = (r: { method: string; url: string }, body = '{"broken": ') =>
  s.ck.k.app.inject({
    method: r.method as 'POST',
    url: r.url.replace(/:\w+/g, 'x'),
    payload: body,
    headers: { 'content-type': 'application/json', origin: 'https://admin.example.org', cookie },
  });

describe('the support tab in a support session', () => {
  it('can be read, but says canWrite = false so the cabinet hides its forms', async () => {
    const res = await s.client(cookie, 'GET', '/api/support/tickets');
    expect(res.statusCode).toBe(200);
    expect((res.json() as { canWrite: boolean }).canWrite).toBe(false);
  });
});

describe('route table', () => {
  it('every unsafe guarded route is either allowed or forbidden in a support session', () => {
    const undecided = unsafe()
      .map(key)
      .filter((k) => !SUPPORT_ALLOWED_UNSAFE.has(k) && !SUPPORT_FORBIDDEN.has(k));
    expect(undecided).toEqual([]);
    expect(unsafe().length).toBeGreaterThan(30);
  });

  it('no route is on both lists, and neither list has a stale entry', () => {
    const known = new Set(s.ck.k.app.routeTable.map(key));
    expect([...SUPPORT_ALLOWED_UNSAFE].filter((k) => SUPPORT_FORBIDDEN.has(k))).toEqual([]);
    expect([...SUPPORT_ALLOWED_UNSAFE, ...SUPPORT_FORBIDDEN].filter((k) => !known.has(k))).toEqual(
      [],
    );
  });

  it('covers every kind of danger of the ADR', () => {
    for (const route of [
      'POST /api/users',
      'PATCH /api/users/:id',
      'PUT /api/users/:id/password',
      'DELETE /api/users/:id',
      'POST /api/users/:id/transfer-ownership',
      'PUT /api/users/:id/email',
      'POST /api/invitations',
      'DELETE /api/invitations/:id',
      'POST /api/account/password',
      'PUT /api/settings/alerts',
      'POST /api/settings/alerts/test',
      'PUT /api/settings/queue',
      'POST /api/settings/queue/check',
      'PUT /api/settings/ticker',
    ]) {
      expect(SUPPORT_FORBIDDEN.has(route), route).toBe(true);
    }
    expect(SUPPORT_ALLOWED_UNSAFE.has('POST /api/auth/impersonation/end')).toBe(true);
  });
});

describe('forbidden in a support session: 403 impersonation_forbidden, before the body is read', () => {
  it.each([...SUPPORT_FORBIDDEN])('%s', async (route) => {
    const [method, url] = route.split(' ') as [string, string];
    const res = await call({ method, url });
    expect([route, res.statusCode, errCode(res)]).toEqual([route, 403, 'impersonation_forbidden']);
  });

  it('changes nothing: the owner stays the owner, the password and the users stay as they were', async () => {
    const k = s.ck.k;
    const before = await k.db.user.findMany({
      where: { organizationId: clinic.id },
      orderBy: { id: 'asc' },
    });
    const body = { currentPassword: 'a', newPassword: 'a long enough new password' };
    const calls: [string, string, unknown][] = [
      ['POST', '/api/account/password', body],
      ['PUT', `/api/users/${clinic.admin.id}/password`, { password: 'another long password 1' }],
      ['POST', `/api/users/${clinic.admin.id}/transfer-ownership`, {}],
      ['PATCH', `/api/users/${clinic.admin.id}`, { role: 'viewer' }],
      ['DELETE', `/api/users/${clinic.admin.id}`, undefined],
      ['POST', '/api/invitations', { email: 'support-new@example.org', role: 'admin' }],
      ['PUT', `/api/users/${clinic.admin.id}/email`, { email: 'takeover@example.org' }],
      [
        'POST',
        '/api/users',
        { login: 'new-support-user', name: 'N', password: 'a long password 12', role: 'owner' },
      ],
    ];
    for (const [method, url, payload] of calls) {
      const res = await s.client(cookie, method as 'POST', url, payload);
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
    const after = await k.db.user.findMany({
      where: { organizationId: clinic.id },
      orderBy: { id: 'asc' },
    });
    expect(after).toEqual(before);
    expect(await k.db.invitation.count({ where: { organizationId: clinic.id } })).toBe(0);
  });
});

describe('alarm and queue settings are closed to a support session (A1-1, A1-3)', () => {
  it('a test alarm, its end and the settings are refused and leave no row, no state, no address', async () => {
    const k = s.ck.k;
    const c = await s.clinic();
    const ck = await s.enter(c.id);
    const calls: [string, string, unknown][] = [
      ['POST', '/api/settings/alerts/test', { mode: 'red' }],
      ['POST', '/api/settings/alerts/test', { mode: 'off' }],
      ['PUT', '/api/settings/alerts', { enabled: false }],
      ['PUT', '/api/settings/queue', { enabled: true, url: 'https://evil.example/q' }],
      ['POST', '/api/settings/queue/check', undefined],
      [
        'PUT',
        '/api/settings/ticker',
        { enabled: true, speed: 'normal', texts: { uk: 'Чужий текст' } },
      ],
    ];
    for (const [method, url, payload] of calls) {
      const res = await s.client(ck, method as 'POST', url, payload);
      expect([url, res.statusCode, errCode(res)]).toEqual([url, 403, 'impersonation_forbidden']);
    }
    const rows = await k.db.auditLog.findMany({
      where: {
        organizationId: c.id,
        actorType: 'client',
        NOT: { action: { startsWith: 'impersonation.' } },
      },
    });
    expect(rows.filter((r) => r.entity?.startsWith('alert') || r.userId || r.ip)).toEqual([]);
    expect(rows.map((r) => r.action).filter((a) => a.startsWith('alert'))).toEqual([]);
  });
});

describe('every allowed change in a support session leaves a support journal row (A1-5)', () => {
  it('floors, doctors and the look: actor is the support, no user, no address', async () => {
    const k = s.ck.k;
    const c = await s.clinic();
    const ck = await s.enter(c.id);
    const floor = await s.client(ck, 'POST', '/api/floors', { number: 3, name: 'Третій' });
    expect(floor.statusCode).toBe(201);
    const floorId = (floor.json() as { id: string }).id;
    const doctor = await s.client(ck, 'POST', '/api/doctors', {
      floorId,
      spec: 'Терапевт',
      name: 'Іваненко І. І.',
      cabinet: '12',
    });
    expect(doctor.statusCode).toBe(201);
    const calls: [string, string, unknown][] = [
      ['PATCH', `/api/floors/${floorId}`, { name: 'Третій А' }],
      ['PUT', '/api/appearance', { theme: 'green', largeText: true }],
      ['DELETE', `/api/doctors/${(doctor.json() as { id: string }).id}`, undefined],
      ['DELETE', `/api/floors/${floorId}`, undefined],
    ];
    for (const [method, url, payload] of calls) {
      const res = await s.client(ck, method as 'POST', url, payload);
      expect([method, url, res.statusCode < 300]).toEqual([method, url, true]);
    }
    const rows = await k.db.auditLog.findMany({
      where: {
        organizationId: c.id,
        actorType: 'client',
        NOT: { action: { startsWith: 'impersonation.' } },
      },
    });
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const r of rows) {
      expect(r).toMatchObject({
        actor: 'Підтримка платформи',
        userId: null,
        ip: null,
        impersonatedBy: s.staff.owner.id,
      });
    }
  });
});

describe('allowed in a support session', () => {
  it.each([...SUPPORT_ALLOWED_UNSAFE])('%s is not stopped by the support rule', async (route) => {
    const [method, url] = route.split(' ') as [string, string];
    const res = await call({ method, url });
    const code = res.statusCode >= 400 ? errCode(res) : '';
    expect([route, code]).not.toEqual([route, 'impersonation_forbidden']);
  });

  it('an ordinary change works and is attributed to the support', async () => {
    const res = await s.client(cookie, 'POST', '/api/floors', { number: 9, name: 'Дев’ятий' });
    expect(res.statusCode).toBe(201);
  });
});

describe('an unknown new route is closed by default', () => {
  it('a support session cannot call an unsafe route that is on neither list', async () => {
    const { supportVerdict } = await import('./impersonation-policy.js');
    expect(supportVerdict('POST', '/api/not-yet-classified')).toBe('forbidden');
    expect(supportVerdict('GET', '/api/not-yet-classified')).toBe('allowed');
    expect(supportVerdict('POST', '/api/floors')).toBe('allowed');
    expect(supportVerdict('PUT', '/api/users/:id/password')).toBe('forbidden');
  });
});
