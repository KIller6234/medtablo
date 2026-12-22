// Board branding (P2.14, ADR 0045): background colour OR picture, the veil strength and the footer.
//   GET    /api/organization/board-brand               any role
//   PUT    /api/organization/board-brand               the owner: colour, veil, footer (a colour drops the picture)
//   PUT    /api/organization/board-brand/background    the owner: the picture itself, raw bytes (drops the colour)
//   DELETE /api/organization/board-brand/background    the owner
// The picture follows the logo rules (ADR 0016, 0020): the type comes from the bytes, never from the
// header; it is decoded and re-encoded (WebP, at most 1920 px, at most 512 KiB). It is served by the
// content-addressed image route of the logo (logo/routes.ts). Support sessions change none of it.
import { randomBytes } from 'node:crypto';
import {
  BOARD_BRAND_LIMITS,
  boardBrandUpdateSchema,
  logoUrlOf,
  LOGO_LIMITS,
  type BoardBrand,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { prepareLogo } from '../logo/store.js';
import { MINUTE_MS } from '../screens/limits.js';
import { WindowLimiter } from '../screens/window-limiter.js';
import { withConflictRetry } from '../tx-errors.js';

const TX = { isolationLevel: 'Serializable', timeout: 8_000 } as const;
const modeOf = (b: BoardBrand): 'none' | 'color' | 'image' =>
  b.image ? 'image' : b.bgColor ? 'color' : 'none';
const length = (v: string | null) => (v ? [...v].length : 0);

const BRAND_SELECT = {
  boardBgColor: true,
  boardBgDim: true,
  footerUk: true,
  footerEn: true,
} as const;
const IMAGE_SELECT = {
  width: true,
  height: true,
  bytes: true,
  sha256: true,
  token: true,
  updatedAt: true,
} as const;
const notFound = () => new AppError(404, 'not_found', 'Заклад не знайдено');

interface BrandRow {
  boardBgColor: string | null;
  boardBgDim: number;
  footerUk: string | null;
  footerEn: string | null;
}
interface ImageRow {
  width: number;
  height: number;
  bytes: number;
  sha256: string;
  token: string;
  updatedAt: Date;
}
export const brandOf = (o: BrandRow, img: ImageRow | null): BoardBrand => ({
  bgColor: o.boardBgColor,
  image: img
    ? {
        url: logoUrlOf(img.sha256, img.token),
        width: img.width,
        height: img.height,
        bytes: img.bytes,
        updatedAt: img.updatedAt.toISOString(),
      }
    : null,
  dim: o.boardBgDim,
  footerUk: o.footerUk,
  footerEn: o.footerEn,
});

export interface BoardBrandDeps {
  db: PrismaClient;
  clock: () => number;
  /** Uploads per user per minute (default 10). */
  uploadsPerMin?: number;
  /** Uploads per organization per hour (default 20). */
  uploadsPerOrgHour?: number;
}

export async function registerBoardBrandRoutes(
  app: FastifyInstance,
  d: BoardBrandDeps,
): Promise<void> {
  const { db } = d;
  const uploads = new WindowLimiter(d.uploadsPerMin ?? 10, MINUTE_MS, d.clock);
  const uploadsByOrg = new WindowLimiter(d.uploadsPerOrgHour ?? 20, 60 * MINUTE_MS, d.clock);
  const read = (req: FastifyRequest) =>
    tenantDb(req, db).$transaction(async (tx) => {
      const org = await tx.organization.findFirst({ select: BRAND_SELECT });
      if (!org) throw notFound();
      const img = await tx.organizationBackground.findFirst({ select: IMAGE_SELECT });
      return brandOf(org, img);
    });

  app.get('/api/organization/board-brand', { onRequest: guard() }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return read(req);
  });

  app.put('/api/organization/board-brand', { onRequest: guard('owner') }, async (req, reply) => {
    const body = validate(req).body(boardBrandUpdateSchema);
    const attempt = () =>
      tenantDb(req, db).$transaction(async (tx) => {
        const org = await tx.organization.findFirst({ select: BRAND_SELECT });
        if (!org) throw notFound();
        const img = await tx.organizationBackground.findFirst({ select: IMAGE_SELECT });
        const before = brandOf(org, img);
        const data = {
          boardBgColor: body.bgColor,
          boardBgDim: body.dim,
          footerUk: body.footerUk,
          footerEn: body.footerEn,
        };
        const same =
          org.boardBgColor === data.boardBgColor &&
          org.boardBgDim === data.boardBgDim &&
          org.footerUk === data.footerUk &&
          org.footerEn === data.footerEn;
        // A colour OR a picture: choosing a colour removes the picture.
        const dropImage = body.bgColor !== null && img !== null;
        if (!same) {
          const { count } = await tx.organization.updateMany({ where: {}, data });
          if (count === 0) throw notFound();
        }
        if (dropImage) await tx.organizationBackground.deleteMany({ where: {} });
        return {
          before,
          after: brandOf({ ...org, ...data }, dropImage ? null : img),
          changed: !same || dropImage,
        };
      }, TX);
    const { before, after, changed } = await withConflictRetry(attempt);
    req.audit = changed
      ? {
          entity: 'board-brand',
          action: 'board_brand_update',
          // Never the footer text itself: its lengths and the change of the mode.
          details: {
            mode: { from: modeOf(before), to: modeOf(after) },
            bgColor: { from: before.bgColor, to: after.bgColor },
            dim: { from: before.dim, to: after.dim },
            footerUkLength: { from: length(before.footerUk), to: length(after.footerUk) },
            footerEnLength: { from: length(before.footerEn), to: length(after.footerEn) },
          },
        }
      : { skip: true };
    reply.header('cache-control', 'no-store');
    return after;
  });

  // The picture routes live in their own scope: ANY content type is taken as raw bytes there (the
  // type is decided from the content), and no other route sees that parser.
  await app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: LOGO_LIMITS.maxBytes },
      (_req, body, done) => done(null, body),
    );

    scope.put(
      '/api/organization/board-brand/background',
      {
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
          {
            maxSide: BOARD_BRAND_LIMITS.imageMaxSide,
            maxStoredBytes: BOARD_BRAND_LIMITS.imageMaxStoredBytes,
            webpOnly: true,
          },
        );
        const organizationId = req.auth!.user.organizationId;
        const attempt = () =>
          tenantDb(req, db).$transaction(async (tx) => {
            const org = await tx.organization.findFirst({ select: BRAND_SELECT });
            if (!org) throw notFound();
            const prev = await tx.organizationBackground.findFirst({
              where: { organizationId },
              select: IMAGE_SELECT,
            });
            // The same picture again with no colour set: nothing to write.
            if (prev?.sha256 === prepared.sha256 && org.boardBgColor === null) {
              return { brand: brandOf(org, prev), changed: false };
            }
            const fields = { ...prepared, token: randomBytes(16).toString('hex') };
            const row = await tx.organizationBackground.upsert({
              where: { organizationId },
              create: { organizationId, ...fields },
              update: fields,
              select: IMAGE_SELECT,
            });
            // A picture OR a colour: the picture replaces the colour.
            await tx.organization.updateMany({ where: {}, data: { boardBgColor: null } });
            return { brand: brandOf({ ...org, boardBgColor: null }, row), changed: true };
          }, TX);
        const out = await withConflictRetry(attempt);
        req.audit = out.changed
          ? {
              entity: 'board-brand',
              action: 'board_background_update',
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
        return out.brand;
      },
    );

    scope.delete(
      '/api/organization/board-brand/background',
      { onRequest: guard('owner') },
      async (req, reply) => {
        const removed = await tenantDb(req, db).$transaction(async (tx) => {
          const prev = await tx.organizationBackground.findFirst({ select: { sha256: true } });
          if (!prev) return false;
          await tx.organizationBackground.deleteMany({ where: {} });
          return true;
        });
        req.audit = removed
          ? { entity: 'board-brand', action: 'board_background_delete' }
          : { skip: true };
        reply.header('cache-control', 'no-store');
        return read(req);
      },
    );
  });
}
