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
import { apkModule } from './apk/routes.js';
import { brandingModule } from './branding/routes.js';
import { clientsModule } from './clients/routes.js';
import { dashboardModule } from './dashboard/routes.js';
import { fieldSchemasModule } from './field-schemas/routes.js';
import { impersonationModule } from './impersonation/routes.js';
import { journalModule } from './journal/routes.js';
import { kbModule } from './kb/routes.js';
import { monitoringModule } from '../monitoring/routes.js';
import type { PartnerLimits } from './partners/access.js';
import { partnersModule } from './partners/routes.js';
import { productsModule } from './products/routes.js';
import { settingsModule } from './settings/routes.js';
import type { PlatformSettings } from './settings/store.js';
import { screensModule } from './screens/routes.js';
import { statusModule } from './status/routes.js';
import { supportModule } from './support/routes.js';
import { teamModule } from './team/routes.js';

export interface PlatformDeps {
  config: Config;
  db: PrismaClient;
  clock: () => number;
  /** The platform settings (СА-12): secrets sealed, a cache that consumers read. */
  settings: PlatformSettings;
  /** The attributed client IP (behind Cloudflare too), for the journal. */
  clientIp: (req: FastifyRequest) => string;
  /** Limit of the bulk routes per IP; the default is set by the route. */
  bulkRateLimit?: { max: number; timeWindowMs: number };
  /** Limit of the dashboard per IP and per user; the default is set by the route. */
  dashboardRateLimit?: { max: number; timeWindowMs: number };
  /** Limits of the partner routes per partner login (ADR 0050); the default is set by the route. */
  partnerRateLimit?: PartnerLimits;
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
  monitoringModule,
  dashboardModule,
  apkModule,
  teamModule,
  supportModule,
  kbModule,
  settingsModule,
  fieldSchemasModule,
  partnersModule,
];
