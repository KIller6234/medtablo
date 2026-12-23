// Shared helpers of the partner tests (not a test file): an owner, a manager and two partners with
// logins, calls with the platform Origin, and the removal of everything the file made.
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import {
  makePlatformKit,
  PLATFORM_ORIGIN,
  type PlatformKit,
  type PlatformKitOptions,
  type TestUser,
} from '../test-kit.js';

export type Who = 'owner' | 'manager' | 'a' | 'b' | 'suspended';
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Caller = (
  method: Method,
  url: string,
  payload?: object,
) => Promise<LightMyRequestResponse>;

export interface PartnersKit {
  k: PlatformKit;
  /** Partner ids by name. */
  partners: { a: string; b: string; suspended: string };
  users: Record<Who, TestUser>;
  planId: string;
  /** Organization ids to remove at the end. */
  created: string[];
  as(who: Who | null): Caller;
  stepUp(who: Who): Promise<void>;
  /** A brand new login (own session, no step-up yet) of a staff role. */
  fresh(role: 'owner' | 'manager'): Promise<{ call: Caller; stepUp(): Promise<void> }>;
  /** Partner ids made by a test through the API: removed after the clients, with their logins. */
  extraPartners: string[];
  /** A client made by the platform and given to a partner (or to nobody). */
  client(partnerId: string | null, over?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

export async function makePartnersKit(
  prefix: string,
  app?: PlatformKitOptions['app'],
  quota: { maxClients: number; maxAccesses: number } = { maxClients: 3, maxAccesses: 3 },
): Promise<PartnersKit> {
  const k = await makePlatformKit({ prefix, ...(app ? { app } : {}) });
  const partners = {
    a: await k.partner('a', { ...quota, rateBp: 1250 }),
    b: await k.partner('b', { ...quota, rateBp: 500 }),
    suspended: await k.partner('s', { ...quota }),
  };
  const users: Record<Who, TestUser> = {
    owner: await k.user('owner', 'owner'),
    manager: await k.user('manager', 'manager'),
    a: await k.user('pa', 'partner', partners.a),
    b: await k.user('pb', 'partner', partners.b),
    suspended: await k.user('ps', 'partner', partners.suspended),
  };
  const cookies = {} as Record<Who, string>;
  for (const who of Object.keys(users) as Who[]) cookies[who] = await k.session(users[who]);
  // The staff changes of partners need a fresh code (ADR 0050); the shared sessions have one.
  // Tests of the step-up itself use `fresh()`.
  await k.stepUp(users.owner, cookies.owner);
  await k.stepUp(users.manager, cookies.manager);
  // Suspended AFTER its session exists: the session must stop working at once.
  await k.db.partner.update({
    where: { id: partners.suspended },
    data: { status: 'suspended', suspendedAt: new Date() },
  });
  const plan = await k.db.plan.create({
    data: {
      name: `${prefix} plan`,
      productCodes: ['medical'],
      priceKind: 'per_screen',
      priceKop: 49_000,
      period: 'month',
      limits: { screens: 4, branches: 2, users: 6 },
      defaultOptions: ['queue'],
    },
  });
  const created: string[] = [];
  const extraPartners: string[] = [];
  let freshN = 0;
  // The shared staff sessions keep a fresh step-up (it lives 5 minutes of the test clock, which
  // some tests move far ahead): renewed before a change, when it is about to run out.
  const stepped: Partial<Record<Who, number>> = { owner: k.now(), manager: k.now() };
  const as: PartnersKit['as'] = (who) => async (method, url, payload) => {
    if (who && method !== 'GET' && stepped[who] !== undefined && k.now() - stepped[who] > 240_000) {
      await k.stepUp(users[who], cookies[who]);
      stepped[who] = k.now();
    }
    return k.app.inject({
      method,
      url: `/api/platform${url}`,
      headers: { origin: PLATFORM_ORIGIN, ...(who ? { cookie: cookies[who] } : {}) },
      ...(payload ? { payload } : {}),
    });
  };

  return {
    k,
    partners,
    users,
    planId: plan.id,
    created,
    as,
    stepUp: (who) => k.stepUp(users[who], cookies[who]),
    extraPartners,
    async fresh(role) {
      freshN += 1;
      const user = await k.user(`fresh${freshN}`, role);
      const cookie = await k.session(user);
      return {
        call: (method, url, payload) =>
          k.app.inject({
            method,
            url: `/api/platform${url}`,
            headers: { origin: PLATFORM_ORIGIN, cookie },
            ...(payload ? { payload } : {}),
          }),
        stepUp: () => k.stepUp(user, cookie),
      };
    },
    async client(partnerId, over = {}) {
      const res = await as('owner')('POST', '/clients', {
        name: `${prefix} ${randomUUID().slice(0, 8)}`,
        region: 10,
        reason: 'new contract',
        ...over,
      });
      if (res.statusCode !== 201) throw new Error(`client: ${res.statusCode} ${res.body}`);
      const { id } = res.json() as { id: string };
      created.push(id);
      if (partnerId) await k.db.organization.update({ where: { id }, data: { partnerId } });
      return id;
    },
    async close() {
      const where = { organizationId: { in: created } };
      await k.db.partnerAccrual.deleteMany({ where });
      await purgeAuditLog(k.db, created);
      await k.db.invitation.deleteMany({ where });
      await k.db.entitlement.deleteMany({ where });
      await k.db.screen.deleteMany({ where });
      await k.db.floor.deleteMany({ where });
      await k.db.branch.deleteMany({ where });
      await k.db.session.deleteMany({ where });
      await k.db.user.deleteMany({ where });
      await k.db.language.deleteMany({ where });
      await k.db.settings.deleteMany({ where });
      await k.db.organization.deleteMany({ where: { id: { in: created } } });
      await k.db.plan.deleteMany({ where: { id: plan.id } });
      await k.db.platformUser.deleteMany({ where: { partnerId: { in: extraPartners } } });
      await k.db.partner.deleteMany({ where: { id: { in: extraPartners } } });
      await k.close();
    },
  };
}
