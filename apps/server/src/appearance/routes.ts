import { appearanceUpdateSchema, organizationProfileUpdateSchema, toLook } from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { BRANDING_SELECT, brandingSchema } from './branding.js';

const SELECT = { theme: true, largeText: true } as const;
const notFound = () => new AppError(404, 'not_found', 'Заклад не знайдено');

/** Board look of the caller's organization: any role reads, only admin writes (SPEC 6.7.3). */
export async function registerAppearanceRoutes(
  app: FastifyInstance,
  db: PrismaClient,
): Promise<void> {
  app.get('/api/appearance', { onRequest: guard() }, async (req, reply) => {
    const org = await tenantDb(req, db).organization.findFirst({ select: SELECT });
    if (!org) throw notFound();
    reply.header('cache-control', 'no-store');
    return toLook(org);
  });

  app.put('/api/appearance', { onRequest: guard('admin') }, async (req, reply) => {
    const body = validate(req).body(appearanceUpdateSchema);
    // Read and write in one transaction, so the journal compares against what was overwritten.
    const { old, changed } = await tenantDb(req, db).$transaction(async (tx) => {
      const before = await tx.organization.findFirst({ select: SELECT });
      if (!before) throw notFound();
      const prev = toLook(before);
      // Saving the same values changes nothing: no write, no updatedAt bump, no journal row.
      const diff = prev.theme !== body.theme || prev.largeText !== body.largeText;
      if (diff) {
        const { count } = await tx.organization.updateMany({ where: {}, data: body });
        if (count === 0) throw notFound();
      }
      return { old: prev, changed: diff };
    });
    req.audit = changed
      ? {
          entity: 'appearance',
          details: {
            theme: { from: old.theme, to: body.theme },
            largeText: { from: old.largeText, to: body.largeText },
          },
        }
      : { skip: true };
    reply.header('cache-control', 'no-store');
    return body;
  });

  const PROFILE = { name: true, subtitle: true } as const;

  app.get('/api/organization', { onRequest: guard() }, async (req, reply) => {
    const org = await tenantDb(req, db).organization.findFirst({ select: PROFILE });
    if (!org) throw notFound();
    reply.header('cache-control', 'no-store');
    return org;
  });

  /** Name and subtitle of the board header (SPEC 6.1.1); the logo upload waits for the customer. */
  app.put('/api/organization', { onRequest: guard('admin') }, async (req, reply) => {
    const body = validate(req).body(organizationProfileUpdateSchema);
    const { old, changed } = await tenantDb(req, db).$transaction(async (tx) => {
      const prev = await tx.organization.findFirst({ select: PROFILE });
      if (!prev) throw notFound();
      const diff = prev.name !== body.name || prev.subtitle !== body.subtitle;
      if (diff) {
        const { count } = await tx.organization.updateMany({ where: {}, data: body });
        if (count === 0) throw notFound();
      }
      return { old: prev, changed: diff };
    });
    if (changed) {
      const details: Record<string, { from: string; to: string }> = {};
      if (old.name !== body.name) details.name = { from: old.name, to: body.name };
      if (old.subtitle !== body.subtitle)
        details.subtitle = { from: old.subtitle, to: body.subtitle };
      req.audit = { entity: 'organization', details };
    } else {
      req.audit = { skip: true };
    }
    reply.header('cache-control', 'no-store');
    return body;
  });

  app.get('/api/organization/branding', { onRequest: guard() }, async (req, reply) => {
    const org = await tenantDb(req, db).organization.findFirst({ select: BRANDING_SELECT });
    if (!org) throw notFound();
    reply.header('cache-control', 'no-store');
    return org;
  });

  /** Name and colour of the sign-in page (СА-17): the clinic owner only. */
  app.put('/api/organization/branding', { onRequest: guard('owner') }, async (req, reply) => {
    const body = validate(req).body(brandingSchema);
    const { old, changed } = await tenantDb(req, db).$transaction(async (tx) => {
      const prev = await tx.organization.findFirst({ select: BRANDING_SELECT });
      if (!prev) throw notFound();
      const diff = prev.displayName !== body.displayName || prev.brandColor !== body.brandColor;
      if (diff) {
        const { count } = await tx.organization.updateMany({ where: {}, data: body });
        if (count === 0) throw notFound();
      }
      return { old: prev, changed: diff };
    });
    req.audit = changed
      ? {
          entity: 'branding',
          details: {
            displayName: { from: old.displayName, to: body.displayName },
            brandColor: { from: old.brandColor, to: body.brandColor },
          },
        }
      : { skip: true };
    reply.header('cache-control', 'no-store');
    return body;
  });
}
