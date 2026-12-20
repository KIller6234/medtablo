// СА-11: the platform team. Rights of every role, the step-up, the one-time link, the last owner,
// and that a change of role or a disabling acts on the live sessions at once.
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import type { MailMessage } from '../../mail/index.js';
import {
  errCode,
  makePlatformKit,
  PASSWORD,
  PLATFORM_ORIGIN,
  type PlatformKit,
  type TestUser,
} from '../test-kit.js';
import { base32Decode, totpCode, totpStep } from '../totp.js';
import { lockTeam } from './service.js';

const MIN = 60_000;
const NEW_PASSWORD = 'a long enough platform password';
const sent: MailMessage[] = [];
let mailFails = false;
let kit: PlatformKit;
let n = 0;
const orgs: string[] = [];

beforeAll(async () => {
  delete process.env.PLATFORM_SETUP_URL;
  kit = await makePlatformKit({
    prefix: 'team',
    app: {
      mail: {
        transport: {
          send: async (m) => {
            if (mailFails) throw new Error('smtp is down');
            sent.push(m);
          },
        },
      },
    },
  });
});
afterAll(async () => {
  await kit.db.session.deleteMany({ where: { organizationId: { in: orgs } } });
  await kit.db.user.deleteMany({ where: { organizationId: { in: orgs } } });
  await purgeAuditLog(kit.db, orgs, ['server-cli']);
  await kit.db.organization.deleteMany({ where: { id: { in: orgs } } });
  await kit.close();
});

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, cookie: string, body?: unknown) =>
  kit.app.inject({
    method,
    url: `/api/platform${url}`,
    headers: { origin: PLATFORM_ORIGIN, cookie },
    ...(body === undefined ? {} : { payload: body as object }),
  });

async function signed(role: 'owner' | 'manager' = 'owner', stepUp = true) {
  n += 1;
  const user = await kit.user(`u${n}`, role);
  const cookie = await kit.session(user);
  if (stepUp) await kit.stepUp(user, cookie);
  return { user, cookie };
}
const row = (id: string) => kit.db.platformUser.findUniqueOrThrow({ where: { id } });
const me = (cookie: string) => call('GET', '/auth/me', cookie);
const journal = (entityId: string, action: string) =>
  kit.db.auditLog.findFirst({
    where: { entityId, action },
    orderBy: { createdAt: 'desc' },
  });
const tokenOf = (link: string) => new URL(link).hash.replace('#token=', '');

interface Issued {
  user: { id: string; email: string; role: string; state: string };
  link: string;
  /** What the server itself answered: absent when the letter went out. */
  answered?: string;
  expiresAt: string;
  delivery: string;
}

const mailedLink = () => /http\S+#token=[A-Za-z0-9_-]{43}/.exec(sent.at(-1)?.text ?? '')![0];
/** The link as the person gets it: from the answer, or from the letter. */
function withLink(body: unknown): Issued {
  const issued = body as Omit<Issued, 'link'> & { link?: string };
  return {
    ...issued,
    ...(issued.link ? { answered: issued.link } : {}),
    link: issued.link ?? mailedLink(),
  };
}

async function add(cookie: string, role: 'owner' | 'manager' = 'manager') {
  n += 1;
  const email = kit.email(`new${n}`);
  const res = await call('POST', '/team', cookie, {
    email,
    name: 'Новий співробітник',
    role,
    reason: 'найняли',
  });
  expect(res.statusCode, res.body).toBe(201);
  return withLink(res.json());
}

/** The person opens the link, sets a password and binds an authenticator. */
async function finishSetup(link: string) {
  const token = tokenOf(link);
  const post = (url: string, payload: object) =>
    kit.app.inject({
      method: 'POST',
      url: `/api/platform/auth/setup${url}`,
      headers: { origin: PLATFORM_ORIGIN },
      payload,
    });
  const started = await post('/start', { token, password: NEW_PASSWORD });
  if (started.statusCode !== 200) return { started, secret: null, done: null };
  const { secret, state } = started.json() as { secret: string; state: string };
  const key = base32Decode(secret);
  const done = await post('/complete', { token, state, code: totpCode(key, totpStep(kit.now())) });
  return { started, secret: key, done };
}

async function signInAs(email: string, secret: Buffer) {
  kit.advance(60_000);
  return kit.login({ email, password: NEW_PASSWORD, code: totpCode(secret, totpStep(kit.now())) });
}

const MUTATIONS: [string, 'POST' | 'PATCH', string, object][] = [
  ['add', 'POST', '/team', { email: 'x@platform.test', name: 'X', role: 'manager' }],
  ['role', 'PATCH', '/team/:id/role', { role: 'owner' }],
  ['disable', 'POST', '/team/:id/disable', {}],
  ['enable', 'POST', '/team/:id/enable', {}],
  ['reset', 'POST', '/team/:id/reset', {}],
];

describe('rights', () => {
  it('nothing without a session', async () => {
    expect((await call('GET', '/team', '')).statusCode).toBe(401);
    for (const [, method, url, body] of MUTATIONS) {
      const res = await call(method, url, '', { ...body, reason: 'r' });
      expect(res.statusCode).toBe(401);
    }
  });

  it('a manager (with a step-up) is refused everything, the list included', async () => {
    const manager = await signed('manager');
    const target = await signed('manager', false);
    expect((await call('GET', '/team', manager.cookie)).statusCode).toBe(403);
    for (const [, method, url, body] of MUTATIONS) {
      const res = await call(method, url.replace(':id', target.user.id), manager.cookie, {
        ...body,
        reason: 'r',
      });
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
    expect((await row(target.user.id)).role).toBe('manager');
  });

  it('an owner without a fresh step-up reads the list but changes nothing', async () => {
    const owner = await signed('owner', false);
    const target = await signed('manager', false);
    expect((await call('GET', '/team', owner.cookie)).statusCode).toBe(200);
    for (const [, method, url, body] of MUTATIONS) {
      const res = await call(method, url.replace(':id', target.user.id), owner.cookie, {
        ...body,
        reason: 'r',
      });
      expect([url, res.statusCode, errCode(res)]).toEqual([url, 403, 'step_up_required']);
    }
    await kit.stepUp(owner.user, owner.cookie);
    kit.advance(5 * MIN + 1000);
    const late = await call('POST', `/team/${target.user.id}/disable`, owner.cookie, {
      reason: 'r',
    });
    expect(errCode(late)).toBe('step_up_required');
  });

  it('every change needs a reason and a known role', async () => {
    const owner = await signed();
    const target = await signed('manager', false);
    for (const [, method, url, body] of MUTATIONS) {
      const res = await call(method, url.replace(':id', target.user.id), owner.cookie, body);
      expect([url, res.statusCode]).toEqual([url, 400]);
    }
    for (const role of ['tech', 'support', 'accountant']) {
      const changed = await call('PATCH', `/team/${target.user.id}/role`, owner.cookie, {
        role,
        reason: 'r',
      });
      expect(changed.statusCode).toBe(400);
      const added = await call('POST', '/team', owner.cookie, {
        email: kit.email(`never-${role}`),
        name: 'X',
        role,
        reason: 'r',
      });
      expect(added.statusCode).toBe(400);
    }
    const missing = await call('POST', '/team/nobody/disable', owner.cookie, { reason: 'r' });
    expect(missing.statusCode).toBe(404);
  });
});

describe('the list', () => {
  it('shows role, state and last sign-in, and no secrets', async () => {
    const owner = await signed('owner', false);
    const res = await call('GET', '/team', owner.cookie);
    const body = res.json() as { selfId: string; items: Record<string, unknown>[] };
    expect(body.selfId).toBe(owner.user.id);
    const self = body.items.find((u) => u.id === owner.user.id)!;
    expect(self).toMatchObject({ role: 'owner', state: 'active', canImpersonate: true });
    expect(typeof self.lastLoginAt).toBe('string');
    expect(res.body).not.toMatch(/passwordHash|totpSecret|tokenHash|argon2/);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('adding a person', () => {
  it('gives a one-time link once, mails it, and the person can then sign in', async () => {
    const owner = await signed();
    sent.length = 0;
    const issued = await add(owner.cookie, 'manager');
    expect(issued.user).toMatchObject({ role: 'manager', state: 'pending' });
    expect(issued.delivery).toBe('sent');
    // The letter went out: the owner is not given the link.
    expect(issued.answered).toBeUndefined();
    expect(issued.link).toMatch(
      new RegExp(`^${PLATFORM_ORIGIN}/admin/setup#token=[A-Za-z0-9_-]{43}$`),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(issued.user.email);
    expect(sent[0]!.text).toContain(issued.link);

    const token = tokenOf(issued.link);
    const stored = await kit.db.platformSetupToken.findMany({
      where: { platformUserId: issued.user.id },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).not.toBe(token);
    const entry = await journal(issued.user.id, 'platform_user.create');
    expect(entry).toMatchObject({ reason: 'найняли', userId: owner.user.id });
    expect(JSON.stringify(entry)).not.toContain(token);
    expect(kit.logs.join('')).not.toContain(token);
    const list = await call('GET', '/team', owner.cookie);
    expect(list.body).not.toContain(token);

    const { done, secret } = await finishSetup(issued.link);
    expect(done!.statusCode).toBe(200);
    expect(await row(issued.user.id)).toMatchObject({
      role: 'manager',
      disabledAt: null,
      canImpersonate: false,
    });
    expect((await signInAs(issued.user.email, secret!)).statusCode).toBe(200);
    // Used once.
    expect(errCode((await finishSetup(issued.link)).started)).toBe('invalid_setup_link');
  });

  it('an owner added this way may sign in as a client', async () => {
    const owner = await signed();
    const issued = await add(owner.cookie, 'owner');
    await finishSetup(issued.link);
    expect(await row(issued.user.id)).toMatchObject({ role: 'owner', canImpersonate: true });
  });

  it('an expired link does not work and the list says so', async () => {
    const owner = await signed();
    const issued = await add(owner.cookie);
    kit.advance(30 * MIN + 1000);
    expect(errCode((await finishSetup(issued.link)).started)).toBe('invalid_setup_link');
    const fresh = await signed('owner', false);
    const list = (await call('GET', '/team', fresh.cookie)).json() as {
      items: { id: string; state: string }[];
    };
    expect(list.items.find((u) => u.id === issued.user.id)!.state).toBe('link_expired');
  });

  it('refuses a taken email and bad input', async () => {
    const owner = await signed();
    const taken = await call('POST', '/team', owner.cookie, {
      email: owner.user.email.toUpperCase(),
      name: 'X',
      role: 'manager',
      reason: 'r',
    });
    expect([taken.statusCode, errCode(taken)]).toEqual([409, 'email_taken']);
    for (const bad of [
      { email: 'not-an-email', name: 'X' },
      { email: kit.email('longname'), name: 'x'.repeat(101) },
      { email: kit.email('noname'), name: '  ' },
      { email: kit.email('bidi'), name: 'a\u202Eb' },
    ]) {
      const res = await call('POST', '/team', owner.cookie, {
        ...bad,
        role: 'manager',
        reason: 'r',
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('a failed mail keeps the person and the link', async () => {
    const owner = await signed();
    mailFails = true;
    try {
      const issued = await add(owner.cookie);
      expect(issued.delivery).toBe('failed');
      expect(issued.answered).toBe(issued.link);
      expect((await finishSetup(issued.link)).done!.statusCode).toBe(200);
    } finally {
      mailFails = false;
    }
  });
});

describe('changing a role', () => {
  it('acts on the live session at once and takes the cabinet right away', async () => {
    const actor = await signed();
    const other = await signed('owner', false);
    expect((await call('GET', '/team', other.cookie)).statusCode).toBe(200);
    const res = await call('PATCH', `/team/${other.user.id}/role`, actor.cookie, {
      role: 'manager',
      reason: 'інша посада',
    });
    expect(res.statusCode).toBe(200);
    expect((await call('GET', '/team', other.cookie)).statusCode).toBe(403);
    expect(await row(other.user.id)).toMatchObject({ role: 'manager', canImpersonate: false });
    const entry = await journal(other.user.id, 'platform_user.role');
    expect(entry).toMatchObject({
      before: { role: 'owner', canImpersonate: true },
      after: { role: 'manager', canImpersonate: false },
      reason: 'інша посада',
    });
    const back = await call('PATCH', `/team/${other.user.id}/role`, actor.cookie, {
      role: 'owner',
      reason: 'назад',
    });
    expect(back.statusCode).toBe(200);
    expect(await row(other.user.id)).toMatchObject({ role: 'owner', canImpersonate: true });
  });

  it('the same role is a conflict', async () => {
    const actor = await signed();
    const res = await call('PATCH', `/team/${actor.user.id}/role`, actor.cookie, {
      role: 'owner',
      reason: 'r',
    });
    expect([res.statusCode, errCode(res)]).toEqual([409, 'nothing_to_change']);
  });
});

/** Leaves only the given accounts as active owners (the other test files share the database). */
async function onlyOwners(ids: string[]) {
  const others = await kit.db.platformUser.findMany({
    where: { role: 'owner', disabledAt: null, id: { notIn: ids } },
    select: { id: true },
  });
  const otherIds = others.map((u) => u.id);
  await kit.db.platformUser.updateMany({
    where: { id: { in: otherIds } },
    data: { disabledAt: new Date() },
  });
  return () =>
    kit.db.platformUser.updateMany({
      where: { id: { in: otherIds } },
      data: { disabledAt: null },
    });
}

describe('the last owner and oneself', () => {
  it('cannot disable or reset oneself', async () => {
    const owner = await signed();
    for (const action of ['disable', 'reset']) {
      const res = await call('POST', `/team/${owner.user.id}/${action}`, owner.cookie, {
        reason: 'r',
      });
      expect([action, res.statusCode, errCode(res)]).toEqual([action, 409, 'self_forbidden']);
    }
  });

  it('the only active owner cannot be demoted', async () => {
    const owner = await signed();
    const restore = await onlyOwners([owner.user.id]);
    try {
      const res = await call('PATCH', `/team/${owner.user.id}/role`, owner.cookie, {
        role: 'manager',
        reason: 'r',
      });
      expect([res.statusCode, errCode(res)]).toEqual([409, 'last_owner']);
      expect((await row(owner.user.id)).role).toBe('owner');
    } finally {
      await restore();
    }
  });

  it('two owners acting against each other at once leave one', async () => {
    for (const action of ['disable', 'role'] as const) {
      const a = await signed();
      const b = await signed();
      const restore = await onlyOwners([a.user.id, b.user.id]);
      try {
        const act = (who: { cookie: string }, target: TestUser) =>
          action === 'disable'
            ? call('POST', `/team/${target.id}/disable`, who.cookie, { reason: 'r' })
            : call('PATCH', `/team/${target.id}/role`, who.cookie, {
                role: 'manager',
                reason: 'r',
              });
        const results = await Promise.all([act(a, b.user), act(b, a.user)]);
        expect(results.filter((r) => r.statusCode === 200)).toHaveLength(1);
        const left = await kit.db.platformUser.count({
          where: { id: { in: [a.user.id, b.user.id] }, role: 'owner', disabledAt: null },
        });
        expect(left).toBe(1);
      } finally {
        await restore();
      }
    }
  });
});

describe('disable, enable, reset', () => {
  async function withSupportSession(userId: string) {
    const org = await kit.db.organization.create({ data: { name: `team clinic ${userId}` } });
    orgs.push(org.id);
    const clinicUser = await kit.db.user.create({
      data: { organizationId: org.id, login: `team-${userId}`, passwordHash: 'x', role: 'owner' },
    });
    const session = await kit.db.session.create({
      data: {
        userId: clinicUser.id,
        organizationId: org.id,
        tokenHash: `team-${userId}`,
        expiresAt: new Date(kit.now() + 30 * MIN),
        impersonatedBy: userId,
      },
    });
    return session.id;
  }

  it('disabling ends every session at once; enabling lets the person back in', async () => {
    const owner = await signed();
    const target = await signed('manager', false);
    const supportSession = await withSupportSession(target.user.id);
    const off = await call('POST', `/team/${target.user.id}/disable`, owner.cookie, {
      reason: 'звільнення',
    });
    expect(off.statusCode).toBe(200);
    expect((await me(target.cookie)).statusCode).toBe(401);
    expect(await kit.db.platformSession.count({ where: { userId: target.user.id } })).toBe(0);
    expect(await kit.db.session.count({ where: { id: supportSession } })).toBe(0);
    kit.advance(60_000);
    const refused = await kit.login({
      email: target.user.email,
      password: PASSWORD,
      code: kit.code(target.user),
    });
    expect(refused.statusCode).toBe(401);
    expect(await journal(target.user.id, 'platform_user.disable')).toMatchObject({
      before: { disabled: false },
      after: { disabled: true },
      reason: 'звільнення',
    });
    const twice = await call('POST', `/team/${target.user.id}/disable`, owner.cookie, {
      reason: 'r',
    });
    expect(twice.statusCode).toBe(409);

    await kit.stepUp(owner.user, owner.cookie);
    const on = await call('POST', `/team/${target.user.id}/enable`, owner.cookie, {
      reason: 'повернувся',
    });
    expect(on.statusCode).toBe(200);
    expect(await journal(target.user.id, 'platform_user.enable')).not.toBeNull();
    await expect(kit.session(target.user)).resolves.toBeTruthy();
  });

  it('a reset ends the sessions, kills the old password and authenticator, gives a link', async () => {
    const owner = await signed();
    const target = await signed('manager', false);
    const supportSession = await withSupportSession(target.user.id);
    sent.length = 0;
    const res = await call('POST', `/team/${target.user.id}/reset`, owner.cookie, {
      reason: 'загубив телефон',
    });
    expect(res.statusCode, res.body).toBe(200);
    const issued = withLink(res.json());
    expect(issued.answered).toBeUndefined();
    expect(issued.user.state).toBe('pending');
    expect(sent).toHaveLength(1);
    expect((await me(target.cookie)).statusCode).toBe(401);
    expect(await kit.db.session.count({ where: { id: supportSession } })).toBe(0);
    kit.advance(60_000);
    const old = await kit.login({
      email: target.user.email,
      password: PASSWORD,
      code: kit.code(target.user),
    });
    expect(old.statusCode).toBe(401);
    const entry = await journal(target.user.id, 'platform_user.reset');
    expect(entry).toMatchObject({ reason: 'загубив телефон' });
    expect(JSON.stringify(entry)).not.toContain(tokenOf(issued.link));

    // A second reset replaces the first link.
    await kit.stepUp(owner.user, owner.cookie);
    const againBody = (
      await call('POST', `/team/${target.user.id}/reset`, owner.cookie, { reason: 'ще раз' })
    ).json();
    const again = withLink(againBody);
    expect(errCode((await finishSetup(issued.link)).started)).toBe('invalid_setup_link');
    const { done, secret } = await finishSetup(again.link);
    expect(done!.statusCode).toBe(200);
    expect((await signInAs(target.user.email, secret!)).statusCode).toBe(200);
  });

  it('disabling a pending person kills the link; enabling needs a finished setup', async () => {
    const owner = await signed();
    const issued = await add(owner.cookie);
    const early = await call('POST', `/team/${issued.user.id}/enable`, owner.cookie, {
      reason: 'r',
    });
    expect([early.statusCode, errCode(early)]).toEqual([409, 'setup_not_finished']);
    const off = await call('POST', `/team/${issued.user.id}/disable`, owner.cookie, {
      reason: 'помилковий email',
    });
    expect(off.statusCode).toBe(200);
    expect((off.json() as { user: { state: string } }).user.state).toBe('link_expired');
    expect(errCode((await finishSetup(issued.link)).started)).toBe('invalid_setup_link');
  });
});

describe('the right to open a client cabinet', () => {
  it('is granted to a manager by the existing route and shown in the list', async () => {
    const owner = await signed();
    const target = await signed('manager', false);
    const res = await call('PATCH', `/users/${target.user.id}/impersonation`, owner.cookie, {
      canImpersonate: true,
      reason: 'підтримка',
    });
    expect(res.statusCode).toBe(200);
    const list = (await call('GET', '/team', owner.cookie)).json() as {
      items: { id: string; canImpersonate: boolean }[];
    };
    expect(list.items.find((u) => u.id === target.user.id)!.canImpersonate).toBe(true);
  });
});

/** Holds the team lock, lets the request pass its guard and wait, then changes the database. */
async function whileLocked<T>(request: () => Promise<T>, change: () => Promise<unknown>) {
  let pending: Promise<T> | undefined;
  await kit.db.$transaction(
    async (tx) => {
      await lockTeam(tx);
      pending = Promise.resolve(request());
      await sleep(500);
      await change();
    },
    { timeout: 20_000 },
  );
  return pending!;
}

describe('a role change of a person who awaits the setup', () => {
  it('replaces the live link, so the old one cannot give the new role', async () => {
    const owner = await signed();
    const issued = await add(owner.cookie, 'manager');
    const res = await call('PATCH', `/team/${issued.user.id}/role`, owner.cookie, {
      role: 'owner',
      reason: 'r',
    });
    expect(res.statusCode, res.body).toBe(200);
    const fresh = withLink(res.json());
    expect(fresh.delivery).toBe('sent');
    expect(fresh.user).toMatchObject({ role: 'owner', state: 'pending' });
    expect(fresh.link).not.toBe(issued.link);
    expect(errCode((await finishSetup(issued.link)).started)).toBe('invalid_setup_link');
    expect((await finishSetup(fresh.link)).done!.statusCode).toBe(200);
  });

  it('issues nothing when there was no live link', async () => {
    const owner = await signed();
    const issued = await add(owner.cookie, 'manager');
    await call('POST', `/team/${issued.user.id}/disable`, owner.cookie, { reason: 'r' });
    const res = await call('PATCH', `/team/${issued.user.id}/role`, owner.cookie, {
      role: 'owner',
      reason: 'r',
    });
    expect(res.json()).not.toHaveProperty('delivery');
    expect((res.json() as Issued).user.state).toBe('link_expired');
  });
});

describe('the right to open a cabinet under the team lock', () => {
  it('is refused to an owner who was demoted while the request waited', async () => {
    const actor = await signed();
    const target = await signed('manager', false);
    const res = await whileLocked(
      () =>
        call('PATCH', `/users/${target.user.id}/impersonation`, actor.cookie, {
          canImpersonate: true,
          reason: 'r',
        }),
      () => kit.db.platformUser.update({ where: { id: actor.user.id }, data: { role: 'manager' } }),
    );
    expect(res.statusCode).toBe(403);
    expect((await row(target.user.id)).canImpersonate).toBe(false);
  });

  it('a setup finishing while the right is taken away does not bring it back', async () => {
    const owner = await signed();
    const issued = await add(owner.cookie, 'manager');
    await kit.db.platformUser.update({
      where: { id: issued.user.id },
      data: { canImpersonate: true },
    });
    const token = tokenOf(issued.link);
    const post = (url: string, payload: object) =>
      kit.app.inject({
        method: 'POST',
        url: `/api/platform/auth/setup${url}`,
        headers: { origin: PLATFORM_ORIGIN },
        payload,
      });
    const started = await post('/start', { token, password: NEW_PASSWORD });
    const { secret, state } = started.json() as { secret: string; state: string };
    const code = totpCode(base32Decode(secret), totpStep(kit.now()));
    let done: ReturnType<typeof post> | undefined;
    await kit.db.$transaction(
      async (tx) => {
        await tx.platformUser.update({
          where: { id: issued.user.id },
          data: { canImpersonate: false },
        });
        // It reads the old value (not committed yet) and then waits for the row.
        done = Promise.resolve(post('/complete', { token, state, code }));
        await sleep(1000);
      },
      { timeout: 20_000 },
    );
    expect((await done!).statusCode).toBe(200);
    expect((await row(issued.user.id)).canImpersonate).toBe(false);
  });
});

describe('without SMTP', () => {
  it('answers the link and never writes the token into the log', async () => {
    const bare = await makePlatformKit({ prefix: 'teamnomail' });
    try {
      const user = await bare.user('owner', 'owner');
      const cookie = await bare.session(user);
      await bare.stepUp(user, cookie);
      const res = await bare.app.inject({
        method: 'POST',
        url: '/api/platform/team',
        headers: { origin: PLATFORM_ORIGIN, cookie },
        payload: { email: bare.email('new'), name: 'X', role: 'manager', reason: 'r' },
      });
      expect(res.statusCode, res.body).toBe(201);
      const body = res.json() as Issued;
      expect(body.delivery).toBe('not_configured');
      expect(bare.logs.join('')).not.toContain(tokenOf(body.link));
    } finally {
      await bare.close();
    }
  });
});
