// Shared helpers of the support-session tests (not a test file): a clinic with an owner, an
// administrator and two kinds of platform staff, plus the ticket -> session flow.
import { randomBytes } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { makeClientsKit, type ClientsKit } from '../platform/clients/test-support.js';
import { sessionCookieName } from './cookies.js';
import { cookieOf, CLIENT_ORIGIN, PLATFORM_ORIGIN, type TestUser } from '../platform/test-kit.js';
import { hashToken } from './service.js';

export interface Clinic {
  id: string;
  name: string;
  owner: { id: string; login: string };
  admin: { id: string; login: string };
}

export interface SupportKit {
  ck: ClientsKit;
  /** A platform owner (may impersonate) and a manager (may not, until granted). */
  staff: { owner: TestUser; manager: TestUser };
  cookies: { owner: string; manager: string };
  clinic(over?: { owner?: boolean }): Promise<Clinic>;
  /** Platform call as `who`. */
  platform(
    who: 'owner' | 'manager',
    method: 'GET' | 'POST' | 'PATCH',
    url: string,
    payload?: object,
  ): Promise<LightMyRequestResponse>;
  /** POST /clients/:id/impersonate; returns the response. */
  issue(
    who: 'owner' | 'manager',
    clinicId: string,
    reason?: string,
  ): Promise<LightMyRequestResponse>;
  /** The ticket token out of an issue response. */
  ticketOf(res: LightMyRequestResponse): string;
  exchange(ticket: string): Promise<LightMyRequestResponse>;
  /** issue + exchange; the session cookie of the support session. */
  enter(clinicId: string, who?: 'owner' | 'manager'): Promise<string>;
  /** A request from the cabinet with a session cookie (the journal row is awaited). */
  client(
    cookie: string,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<LightMyRequestResponse>;
  /** A plain client session (no support). */
  plainSession(userId: string, organizationId: string): Promise<string>;
  close(): Promise<void>;
}

export async function makeSupportKit(
  prefix: string,
  opts: {
    defaultLimits?: boolean;
    apiRateLimit?: { read: number; write: number; windowMs: number };
    /** Extra environment of the server (e.g. REQUIRE_VERIFIED_EMAIL). */
    env?: Record<string, string>;
  } = {},
): Promise<SupportKit> {
  const ck = await makeClientsKit(
    prefix,
    {
      ...(opts.defaultLimits
        ? {}
        : {
            auth: {
              loginRateLimit: { max: 1000, timeWindowMs: 60_000 },
              authRateLimit: { max: 1000, timeWindowMs: 60_000 },
            },
          }),
      ...(opts.apiRateLimit ? { apiRateLimit: opts.apiRateLimit } : {}),
    },
    opts.env,
  );
  const { k } = ck;
  const owner = await k.user('staff-owner', 'owner');
  const manager = await k.user('staff-manager', 'manager');
  const cookies = { owner: await k.session(owner), manager: await k.session(manager) };
  const staff = { owner, manager };
  let seq = 0;

  // ADR 0038: a ticket and a change of the right need a fresh authenticator code. One is given
  // when the 5 minute mark of that session has run out, so most calls move the test clock not at all.
  const markedUntil = { owner: 0, manager: 0 };
  // Tests move the clock far (a 30 minute support session): a platform session idle for 40 minutes
  // would be gone (ADR 0038), so it is signed in again, as the person at the console would.
  const lastUse = { owner: k.now(), manager: k.now() };
  const platform: SupportKit['platform'] = async (who, method, url, payload) => {
    if (k.now() - lastUse[who] > 40 * 60_000) {
      cookies[who] = await k.session(staff[who]);
      markedUntil[who] = 0;
    }
    lastUse[who] = k.now();
    if (method !== 'GET' && markedUntil[who] - 1000 < k.now()) {
      await k.stepUp(staff[who], cookies[who]);
      markedUntil[who] = k.now() + 300_000;
    }
    return k.app.inject({
      method,
      url: `/api/platform${url}`,
      headers: { origin: PLATFORM_ORIGIN, cookie: cookies[who] },
      ...(payload ? { payload } : {}),
    });
  };
  const issue: SupportKit['issue'] = (who, clinicId, reason = 'ticket 4711') =>
    platform(who, 'POST', `/clients/${clinicId}/impersonate`, { reason });
  const ticketOf = (res: LightMyRequestResponse) => {
    const { url } = res.json() as { url: string };
    // The ticket travels in the fragment, so it never reaches an access log.
    return new URLSearchParams(new URL(url, 'https://x.example').hash.slice(1)).get('ticket') ?? '';
  };
  const exchange: SupportKit['exchange'] = (ticket) =>
    k.app.inject({
      method: 'POST',
      url: '/api/auth/impersonation/exchange',
      headers: { origin: CLIENT_ORIGIN },
      payload: { ticket },
    });
  const client: SupportKit['client'] = async (cookie, method, url, payload) => {
    const res = await k.app.inject({
      method,
      url,
      headers: { origin: CLIENT_ORIGIN, ...(cookie ? { cookie } : {}) },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
    await k.app.auditIdle();
    return res;
  };

  return {
    ck,
    staff,
    cookies,
    platform,
    issue,
    ticketOf,
    exchange,
    client,
    async clinic(over = {}) {
      const id = await ck.client({ name: `${prefix} clinic ${(seq += 1)}` });
      const make = (role: 'owner' | 'admin') =>
        k.db.user.create({
          data: {
            organizationId: id,
            login: `${prefix}-${role}-${seq}-${randomBytes(3).toString('hex')}`,
            name: role,
            role,
            passwordHash: 'argon-hash-never-returned',
          },
          select: { id: true, login: true },
        });
      const admin = await make('admin');
      const ownerUser = over.owner === false ? admin : await make('owner');
      const org = await k.db.organization.findUniqueOrThrow({ where: { id } });
      return { id, name: org.name, owner: ownerUser, admin };
    },
    async enter(clinicId, who = 'owner') {
      const res = await exchange(ticketOf(await issue(who, clinicId)));
      if (res.statusCode !== 200) throw new Error(`enter: ${res.statusCode} ${res.body}`);
      return cookieOf(res);
    },
    async plainSession(userId, organizationId) {
      const token = randomBytes(32).toString('base64url');
      await k.db.session.create({
        data: {
          organizationId,
          userId,
          tokenHash: hashToken(token),
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      });
      return `${sessionCookieName({ isProduction: false })}=${token}`;
    },
    close: () => ck.close(),
  };
}
