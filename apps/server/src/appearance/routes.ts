import { appearanceUpdateSchema, toLook } from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { requireAuth, requireRole, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';

const SELECT = { theme: true, largeText: true } as const;
const notFound = () => new AppError(404, 'not_found', 'Заклад не знайдено');

/** Board look of the caller's organization: any role reads, only admin writes (SPEC 6.7.3). */
export async function registerAppearanceRoutes(
  app: FastifyInstance,
  db: PrismaClient,
): Promise<void> {
  app.get('/api/appearance', { preHandler: requireAuth }, async (req, reply) => {
    const org = await tenantDb(req, db).organization.findFirst({ select: SELECT });
    if (!org) throw notFound();
    reply.header('cache-control', 'no-store');
    return toLook(org);
  });

  app.put('/api/appearance', { preHandler: requireRole('admin') }, async (req, reply) => {
    const body = validate(req).body(appearanceUpdateSchema);
    // Read and write in one transaction, so the journal compares against what was overwritten.
    const was = await tenantDb(req, db).$transaction(async (tx) => {
      const before = await tx.organization.findFirst({ select: SELECT });
      if (!before) throw notFound();
      const old = toLook(before);
      // Saving the same values changes nothing: no write, no updatedAt bump, no journal row.
      if (old.theme !== body.theme || old.largeText !== body.largeText) {
        const { count } = await tx.organization.updateMany({ where: {}, data: body });
        if (count === 0) throw notFound();
      }
      return old;
    });
    const changed = was.theme !== body.theme || was.largeText !== body.largeText;
    req.audit = changed
      ? {
          entity: 'appearance',
          details: {
            theme: { from: was.theme, to: body.theme },
            largeText: { from: was.largeText, to: body.largeText },
          },
        }
      : { skip: true };
    reply.header('cache-control', 'no-store');
    return body;
  });
}
