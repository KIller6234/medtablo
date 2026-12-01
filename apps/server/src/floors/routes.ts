import type { FastifyInstance } from 'fastify';
import { requireAuth, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';

/** Read-only floor list for every role (the doctor filter needs it). Editing floors is task 2.4. */
export async function registerFloorRoutes(app: FastifyInstance, db: PrismaClient): Promise<void> {
  app.get('/api/floors', { preHandler: requireAuth }, async (req, reply) => {
    const items = await tenantDb(req, db).floor.findMany({
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
      select: { id: true, number: true, name: true, shelter: true },
    });
    reply.header('cache-control', 'no-store');
    return { items };
  });
}
