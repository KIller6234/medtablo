// The place where platform features register their routes: write a PlatformModule in your feature's
// file and add it to PLATFORM_MODULES. app.ts stays as it is.
//
// A module gets a Fastify scope with the prefix /api/platform, so its paths are relative to it.
// - Every route needs `{ onRequest: platformGuard(...) }`, otherwise the server does not start.
// - Unsafe methods are already protected by the platform Origin check and the per-IP rate limit.
// - A change takes `reason: reasonSchema` in its body and calls writePlatformAudit() in the same
//   transaction as the change (audit.ts).
// - `db` is the UNSCOPED client: it sees every client. Filter by organization where it matters.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db.js';
import { brandingModule } from './branding/routes.js';
import { clientsModule } from './clients/routes.js';
import { impersonationModule } from './impersonation/routes.js';
import { journalModule } from './journal/routes.js';
import { productsModule } from './products/routes.js';
import { screensModule } from './screens/routes.js';
import { statusModule } from './status/routes.js';

export interface PlatformDeps {
  config: Config;
  db: PrismaClient;
  clock: () => number;
  /** The attributed client IP (behind Cloudflare too), for the journal. */
  clientIp: (req: FastifyRequest) => string;
}

export type PlatformModule = (scope: FastifyInstance, deps: PlatformDeps) => void | Promise<void>;

export const PLATFORM_MODULES: readonly PlatformModule[] = [
  brandingModule,
  clientsModule,
  impersonationModule,
  productsModule,
  screensModule,
  journalModule,
  statusModule,
];
