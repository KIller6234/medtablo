import {
  screenPairPreviewSchema,
  screenPairSchema,
  screenPatchSchema,
  type ScreenPatch,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import type { Liveness } from './liveness.js';
import type { PairService } from './pair-service.js';
import { SCREEN_SELECT, presentScreen } from './present.js';
import { patchScreen, screenNotFound } from './screen-service.js';

const idParam = z.object({ id: z.string().min(1).max(64) });

export interface AdminRouteDeps {
  db: PrismaClient;
  service: PairService;
  liveness: Liveness;
  clock: () => number;
  clientIp: ClientIpResolver;
}

/**
 * Failed code entries leave a trace for the operator (not in the audit journal: it records
 * changes). Never the code, never IPs: who (user, organization) and how it ended.
 */
async function logRejected<T>(req: FastifyRequest, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (
      e instanceof AppError &&
      (e.code === 'pair_code_invalid' || e.code === 'pair_rate_limited')
    ) {
      const outcome = e.code === 'pair_code_invalid' ? 'pair_code_rejected' : 'pair_rate_limited';
      req.log.warn(
        { userId: req.auth!.user.id, organizationId: req.auth!.user.organizationId, outcome },
        'pair code attempt',
      );
    }
    throw e;
  }
}

/** Admin side of the screens (ADR 0005 section 4): session cookie only, viewer reads. */
export function registerScreenAdminRoutes(app: FastifyInstance, d: AdminRouteDeps): void {
  const write = { onRequest: guard('admin', 'editor') };
  const actor = (req: Parameters<typeof tenantDb>[0]) => ({
    id: req.auth!.user.id,
    organizationId: req.auth!.user.organizationId,
  });

  app.get('/api/screens', { onRequest: guard() }, async (req) => {
    const rows = await tenantDb(req, d.db).screen.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: SCREEN_SELECT,
    });
    const now = d.clock();
    return {
      items: rows.map((r) => presentScreen(r, d.liveness, now)),
      serverTime: new Date(now).toISOString(),
    };
  });

  app.post('/api/screens/pair/preview', write, async (req) => {
    const { code } = validate(req).body(screenPairPreviewSchema);
    req.audit = { skip: true }; // a read: the code is not consumed
    return logRejected(req, () => d.service.preview(actor(req), code, d.clientIp(req)));
  });

  app.post('/api/screens/pair', write, async (req, reply) => {
    const body = validate(req).body(screenPairSchema);
    const screen = await logRejected(req, () =>
      d.service.pair(actor(req), body, req.server.changes.hooksFor(req)),
    );
    // Never the code, the token or the name: only the floor.
    req.audit = {
      entity: 'screen',
      action: 'pair',
      entityId: screen.id,
      details: { floorId: screen.floorId },
    };
    return reply.status(201).send(presentScreen(screen, d.liveness, d.clock()));
  });

  app.patch('/api/screens/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body: ScreenPatch = validate(req).body(screenPatchSchema);
    const row = await patchScreen(tenantDb(req, d.db), id, body);
    req.audit = {
      entity: 'screen',
      action: 'update',
      entityId: id,
      details: {
        fields: Object.keys(body).sort(),
        ...(body.floorId !== undefined ? { floorId: body.floorId } : {}),
      },
    };
    return presentScreen(row, d.liveness, d.clock());
  });

  app.delete('/api/screens/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const { count } = await tenantDb(req, d.db).screen.deleteMany({ where: { id } });
    if (count === 0) throw screenNotFound();
    d.liveness.drop(id); // revocation is already in effect: requireScreen reads the row
    req.audit = { entity: 'screen', action: 'delete', entityId: id };
    return reply.status(204).send();
  });
}
