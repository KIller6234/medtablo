import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { redactDetails } from './redact.js';

const query = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(64).optional(),
  userId: z.string().min(1).max(64).optional(),
  action: z.string().min(1).max(64).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export async function registerAuditRoutes(app: FastifyInstance, db: PrismaClient): Promise<void> {
  // Admin only. The IP is part of the answer for that reason; organizationId never is.
  app.get('/api/audit', { onRequest: guard('admin') }, async (req, reply) => {
    const q = validate(req).query(query);
    const scoped = tenantDb(req, db);
    if (q.cursor) {
      // Must be a row of the caller's own organization (no position oracle for foreign ids).
      const row = await scoped.auditLog.findFirst({
        where: { id: q.cursor },
        select: { id: true },
      });
      if (!row) throw new AppError(400, 'bad_cursor', 'Некоректний курсор');
    }
    const rows = await scoped.auditLog.findMany({
      where: {
        ...(q.userId ? { userId: q.userId } : {}),
        ...(q.action ? { action: q.action } : {}),
        ...(q.from || q.to
          ? { createdAt: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lte: q.to } : {}) } }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        createdAt: true,
        actor: true,
        userId: true,
        action: true,
        entity: true,
        entityId: true,
        ip: true,
        details: true,
        impersonatedBy: true,
      },
    });
    // A support session shows as «Підтримка платформи» (no e-mail, no address); the id stays here.
    const items = rows.slice(0, q.limit).map(({ impersonatedBy, ...r }) => ({
      ...r,
      support: impersonatedBy !== null,
      details: redactDetails(r.details),
    }));
    reply.header('cache-control', 'no-store');
    return { items, nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null };
  });
}
