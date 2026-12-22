// Shared helpers of the client and access tests (not a test file): a signed-in owner and manager,
// calls with the platform Origin, and removal of every organization the file created.
import { randomUUID } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { purgeAuditLog } from '../../../../../tests/support/purge-platform-audit.js';
import {
  makePlatformKit,
  PLATFORM_ORIGIN,
  type PlatformKit,
  type PlatformKitOptions,
} from '../test-kit.js';

export const PUBLIC_URL = 'https://boards.example.org';

export interface ClientsKit {
  k: PlatformKit;
  /** Organization ids to remove at the end. */
  created: string[];
  as(who: 'owner' | 'manager' | null): Caller;
  /** A fresh authenticator code for the session of this role (ADR 0038). */
  stepUp(who: 'owner' | 'manager'): Promise<void>;
  /** A client made through the API; returns its id. */
  client(over?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Caller = (
  method: Method,
  url: string,
  payload?: object,
) => Promise<LightMyRequestResponse>;

export async function makeClientsKit(
  prefix: string,
  app?: PlatformKitOptions['app'],
  env: Record<string, string> = {},
): Promise<ClientsKit> {
  const k = await makePlatformKit({
    prefix,
    env: { PUBLIC_URL, ...env },
    ...(app ? { app } : {}),
  });
  const owner = await k.user('owner', 'owner');
  const manager = await k.user('manager', 'manager');
  const cookies = { owner: await k.session(owner), manager: await k.session(manager) };
  const users = { owner, manager };
  const created: string[] = [];
  const as: ClientsKit['as'] = (who) => (method, url, payload) =>
    k.app.inject({
      method,
      url: `/api/platform${url}`,
      headers: { origin: PLATFORM_ORIGIN, ...(who ? { cookie: cookies[who] } : {}) },
      ...(payload ? { payload } : {}),
    });

  return {
    k,
    created,
    as,
    stepUp: (who) => k.stepUp(users[who], cookies[who]),
    async client(over = {}) {
      const res = await as('owner')('POST', '/clients', {
        name: `${prefix} ${randomUUID().slice(0, 8)}`,
        region: 10,
        reason: 'new contract',
        ...over,
      });
      if (res.statusCode !== 201) throw new Error(`client: ${res.statusCode} ${res.body}`);
      const { id } = res.json() as { id: string };
      created.push(id);
      return id;
    },
    async close() {
      const where = { organizationId: { in: created } };
      await purgeAuditLog(k.db, created);
      await k.db.entitlement.deleteMany({ where });
      await k.db.screen.deleteMany({ where });
      await k.db.floor.deleteMany({ where });
      await k.db.branch.deleteMany({ where });
      await k.db.session.deleteMany({ where });
      await k.db.invitation.deleteMany({ where });
      await k.db.passwordResetToken.deleteMany({ where });
      await k.db.user.deleteMany({ where });
      await k.db.language.deleteMany({ where });
      await k.db.settings.deleteMany({ where });
      await k.db.organization.deleteMany({ where: { id: { in: created } } });
      await k.close();
    },
  };
}
