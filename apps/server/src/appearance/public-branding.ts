// PUBLIC: what the branded sign-in page shows (ADR 0018, ADR 0019). Only the name, the logo and the
// colour and footer text of one organization addressed by its uuid or slug; an unknown or deleted one gets the same
// shape with nulls, no earlier than a known one. There is no list.
import { setTimeout as sleep } from 'node:timers/promises';
import { logoUrlOf } from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { MINUTE_MS } from '../screens/limits.js';
import { WindowLimiter } from '../screens/window-limiter.js';
import { clinicWhere } from './branding.js';

export interface PublicBrandingDeps {
  db: PrismaClient;
  clock: () => number;
  /** Bucket key of the client address (the IPv6 /64 for v6). */
  clientIp: (req: FastifyRequest) => string;
  /** Lookups per address per minute (default 60). */
  perMinute?: number;
  /** Lookups per minute from all addresses together (default 600): the route is public. */
  globalPerMinute?: number;
  /** Every answer takes at least this long, so the time does not tell whether a row was found. */
  minAnswerMs?: number;
}

export function registerPublicBranding(app: FastifyInstance, d: PublicBrandingDeps): void {
  const { db, minAnswerMs = 100 } = d;
  const perIp = new WindowLimiter(d.perMinute ?? 60, MINUTE_MS, d.clock);
  const overall = new WindowLimiter(d.globalPerMinute ?? 600, MINUTE_MS, d.clock);
  const refuse = (retryAfterSec: number): AppError =>
    new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', { retryAfterSec });

  app.get('/api/public/branding/:key', async (req, reply) => {
    const verdict = perIp.hit(d.clientIp(req));
    if (!verdict.ok) throw refuse(verdict.retryAfterSec);
    const total = overall.hit('all');
    if (!total.ok) throw refuse(total.retryAfterSec);
    const started = performance.now();
    const where = clinicWhere((req.params as { key: string }).key);
    // Unscoped on purpose: the organization is not known before its address is looked up.
    const org = where
      ? await db.organization.findFirst({
          where,
          select: {
            name: true,
            displayName: true,
            brandColor: true,
            footerUk: true,
            footerEn: true,
            logo: { select: { sha256: true, token: true } },
          },
        })
      : null;
    await sleep(Math.max(0, minAnswerMs - (performance.now() - started)));
    reply.header('x-robots-tag', 'noindex, nofollow').header('cache-control', 'no-store');
    return {
      name: org ? (org.displayName ?? org.name) : null,
      logoUrl: org?.logo ? logoUrlOf(org.logo.sha256, org.logo.token) : null,
      color: org?.brandColor ?? null,
      // The footer of the sign-in page (P2.14): plain text; the cabinet speaks Ukrainian.
      footer: org ? (org.footerUk ?? org.footerEn ?? null) : null,
    };
  });
}
