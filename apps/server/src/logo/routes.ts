// Organization logo (task A.1, ADR 0016).
//   admin:  GET / PUT / DELETE /api/settings/organization/logo   (read: any role, write: the owner, ADR 0019)
//   public: GET /api/player/logo/:sha256                          (content addressed, see below)
import { LOGO_ADDRESS_RE, LOGO_LIMITS } from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LOCKED_RESPONSE_CSP } from '../security-headers.js';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import { MINUTE_MS } from '../screens/limits.js';
import { etagMatches } from '../screens/state-cache.js';
import { WindowLimiter } from '../screens/window-limiter.js';
import { INFO, infoOf, prepareLogo, storeLogo } from './store.js';

export interface LogoRoutesDeps {
  db: PrismaClient;
  clock: () => number;
  /** Bucket key of the client address (the IPv6 /64 for v6). */
  clientIp: (req: FastifyRequest) => string;
  /** Uploads per user per minute (default 10). */
  uploadsPerMin?: number;
  /** Uploads per organization per hour, however many admins it has (default 20). */
  uploadsPerOrgHour?: number;
  /** Per-address limit of the public image route; default 120 per minute. */
  publicPerMin?: number;
}

export async function registerLogoRoutes(app: FastifyInstance, d: LogoRoutesDeps): Promise<void> {
  const { db } = d;
  const uploads = new WindowLimiter(d.uploadsPerMin ?? 10, MINUTE_MS, d.clock);
  // Each different upload rewrites a TOAST row, adds a journal row and makes every board refetch:
  // an organization-wide cap stops many admin accounts (or a stolen session) from multiplying the user limit.
  const uploadsByOrg = new WindowLimiter(d.uploadsPerOrgHour ?? 20, 60 * MINUTE_MS, d.clock);

  // The admin routes live in their own scope: the body parser there takes ANY content type as raw
  // bytes (the type of the file is decided from its content, never from this header), and no other
  // route sees that parser.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: LOGO_LIMITS.maxBytes },
      (_req, body, done) => done(null, body),
    );

    scope.get('/api/settings/organization/logo', { onRequest: guard() }, async (req, reply) => {
      const row = await tenantDb(req, db).organizationLogo.findFirst({ select: INFO });
      reply.header('cache-control', 'no-store');
      return infoOf(row);
    });

    scope.put(
      '/api/settings/organization/logo',
      {
        // Authentication runs before the body is read; the size limit is the parser's.
        onRequest: guard('owner'),
        bodyLimit: LOGO_LIMITS.maxBytes,
        preHandler: async (req) => {
          const v = uploads.hit(req.auth!.user.id);
          const o = v.ok ? uploadsByOrg.hit(req.auth!.user.organizationId) : v;
          if (!o.ok) {
            throw new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', {
              retryAfterSec: o.retryAfterSec,
            });
          }
        },
      },
      async (req, reply) => {
        const prepared = await prepareLogo(
          Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
          req.log,
        );
        const organizationId = req.auth!.user.organizationId;
        const row = await tenantDb(req, db).$transaction((tx) =>
          storeLogo(tx, organizationId, prepared),
        );
        req.audit = row.changed
          ? {
              entity: 'organization-logo',
              action: 'logo_update',
              details: {
                mime: prepared.mime,
                width: prepared.width,
                height: prepared.height,
                bytes: prepared.bytes,
                sha256: prepared.sha256.slice(0, 12),
              },
            }
          : { skip: true };
        reply.header('cache-control', 'no-store');
        return infoOf(row.row);
      },
    );

    scope.delete(
      '/api/settings/organization/logo',
      { onRequest: guard('owner') },
      async (req, reply) => {
        const removed = await tenantDb(req, db).$transaction(async (tx) => {
          const prev = await tx.organizationLogo.findFirst({ select: { sha256: true } });
          if (!prev) return false;
          await tx.organizationLogo.deleteMany({ where: {} });
          return true;
        });
        req.audit = removed
          ? { entity: 'organization-logo', action: 'logo_delete' }
          : { skip: true };
        reply.header('cache-control', 'no-store');
        return infoOf(null);
      },
    );
  });

  // PUBLIC image route. A board cannot send its Bearer token with an <img> request, so the address
  // IS the access key: `<sha256>-<random token>` (the hash lets the service worker verify the bytes, the
  // 128-bit token makes the address unguessable even for someone who holds the same public picture).
  // It leaks nothing but a picture that is shown on a public screen anyway. The lookup is deliberately
  // unscoped (the organization is not known before the address is) and returns only the image.
  const perIp = new WindowLimiter(d.publicPerMin ?? 120, MINUTE_MS, d.clock);
  app.get('/api/player/logo/:address', async (req, reply) => {
    const ip = d.clientIp(req);
    const verdict = perIp.hit(ip);
    if (!verdict.ok) {
      throw new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', {
        retryAfterSec: verdict.retryAfterSec,
      });
    }
    const { address } = req.params as { address: string };
    if (!LOGO_ADDRESS_RE.test(address)) throw new AppError(404, 'not_found', 'Не знайдено');
    const [hash, token] = address.split('-') as [string, string];
    const etag = `"${address}"`;
    const matches = etagMatches(req.headers['if-none-match'], etag);
    // A matching If-None-Match never loads the bytes (the existence check still runs, so a 304 is no oracle).
    const where = { token, organization: { deletedAt: null } };
    const select = matches
      ? { mime: true, sha256: true }
      : { mime: true, sha256: true, data: true };
    // The address is the one of a logo or of the board background picture (P2.14, ADR 0045): the
    // tokens are random and distinct, and both tables are looked up the same unscoped way.
    const row =
      (await db.organizationLogo.findFirst({ where, select })) ??
      (await db.organizationBackground.findFirst({ where, select }));
    if (!row || row.sha256 !== hash) throw new AppError(404, 'not_found', 'Не знайдено');
    reply
      .header('etag', etag)
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', 'inline')
      // Even if a browser were made to render the file as a document, nothing in it may run.
      .header('content-security-policy', LOCKED_RESPONSE_CSP);
    if (matches) return reply.status(304).send();
    // The type is the one validated at upload (a CHECK constraint keeps it to three values).
    reply.type(row.mime);
    return reply.send(Buffer.from((row as { data: Uint8Array }).data));
  });
}
