import { createHash } from 'node:crypto';
import {
  FLOOR_LIMITS,
  floorCreateSchema,
  floorPatchSchema,
  type FloorPatch,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';
import {
  branchWhere,
  resolveActiveBranch,
  userBranchScope,
  visibleBranchScope,
} from '../switcher/active-branch.js';
import { isForeignKeyViolation, isUniqueViolation } from '../tx-errors.js';

const idParam = z.object({ id: z.string().min(1).max(64) });
/** `scope=all`: floors of every branch the caller may see (screens and ticker zones). */
const listQuery = z.object({ scope: z.literal('all').optional() });

const SELECT = {
  id: true,
  number: true,
  name: true,
  shelter: true,
  _count: { select: { doctors: true, screens: true } },
} as const;

type Row = {
  id: string;
  number: number;
  name: string;
  shelter: string;
  _count: { doctors: number; screens: number };
};
const present = ({ _count, ...f }: Row) => ({
  ...f,
  doctors: _count.doctors,
  screens: _count.screens,
});

const digest = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16);

/**
 * Journal details of a PATCH. The shelter text (a safety instruction read during an alert) and
 * the name stay out of the journal: a changed shelter is recorded as a hash prefix and a length of
 * the old and the new value, which is enough to see that and when it was changed or cleared.
 * A shelter sent with its current value is not a change.
 */
function patchDetails(body: FloorPatch, before: string, after: string): Record<string, unknown> {
  const shelterChanged = body.shelter !== undefined && before !== after;
  const fields = Object.keys(body)
    .filter((k) => k !== 'shelter' || shelterChanged)
    .sort();
  if (!shelterChanged) return { fields };
  return {
    fields,
    shelterHash: { from: digest(before), to: digest(after) },
    shelterLen: { from: before.length, to: after.length },
  };
}

/**
 * Who and when last changed the shelter of each floor (R1.7), read from the journal (no column):
 * the newest `floor` row that recorded a shelter change (a hash on a patch, a length on a create).
 * The database filters on the key, so any number of other changes of the floor in between
 * (name, number) never hides it; one row per floor comes back.
 */
async function lastShelterChanges(
  scoped: ReturnType<typeof tenantDb>,
  floorIds: string[],
): Promise<Map<string, { by: string; at: string }>> {
  const out = new Map<string, { by: string; at: string }>();
  if (floorIds.length === 0) return out;
  const rows = await scoped.auditLog.findMany({
    where: {
      entity: 'floor',
      entityId: { in: floorIds },
      actorType: 'client',
      OR: [
        { details: { path: ['shelterHash'], not: Prisma.JsonNull } },
        { details: { path: ['shelterLen'], not: Prisma.JsonNull } },
      ],
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    distinct: ['entityId'],
    select: { entityId: true, actor: true, createdAt: true },
  });
  for (const r of rows) {
    if (r.entityId && !out.has(r.entityId))
      out.set(r.entityId, { by: r.actor, at: r.createdAt.toISOString() });
  }
  return out;
}

const notFound = () => new AppError(404, 'not_found', 'Поверх не знайдено');
const numberTaken = () =>
  new AppError(409, 'floor_number_taken', 'Поверх з таким номером уже існує');

const inUse = (doctors: number, screens: number) =>
  new AppError(409, 'floor_in_use', 'Поверх використовується: спершу перенесіть лікарів і екрани', {
    doctors,
    screens,
  });

/** Floors of the caller's organization: any role reads, admin/editor write. */
export async function registerFloorRoutes(app: FastifyInstance, db: PrismaClient): Promise<void> {
  const write = { onRequest: guard('admin', 'editor') };

  app.get('/api/floors', { onRequest: guard() }, async (req, reply) => {
    const { scope } = validate(req).query(listQuery);
    const scoped = tenantDb(req, db);
    const where =
      scope === 'all'
        ? ((await visibleBranchScope(req, scoped))?.rows ?? {})
        : branchWhere(await resolveActiveBranch(req, scoped));
    const rows = await scoped.floor.findMany({
      where,
      orderBy: [{ number: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
    // The journal is written after the answer of a write: wait for it, so a reload right after
    // a save already shows the new "changed by".
    await app.auditIdle();
    const changes = await lastShelterChanges(
      tenantDb(req, db),
      rows.map((r) => r.id),
    );
    reply.header('cache-control', 'no-store');
    // Tells the panels not to offer "all floors" to a limited account (the server refuses it).
    const limited = scope === 'all' && (await userBranchScope(req, scoped)) !== null;
    return {
      items: rows.map((r) => ({ ...present(r), shelterChanged: changes.get(r.id) ?? null })),
      ...(limited ? { allFloorsAllowed: false } : {}),
    };
  });

  app.post('/api/floors', write, async (req, reply) => {
    const body = validate(req).body(floorCreateSchema);
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    // The limit is soft: counted inside the transaction on READ COMMITTED (see ARCHITECTURE.md).
    const floor = await scoped
      .$transaction(async (tx) => {
        if ((await tx.floor.count()) >= FLOOR_LIMITS.perOrganization) {
          throw new AppError(409, 'floor_limit', 'Досягнуто ліміт кількості поверхів закладу');
        }
        return tx.floor.create({
          data: { ...body, organizationId: '', branchId: active.id },
          select: SELECT,
        });
      })
      .catch((e: unknown) => {
        if (isUniqueViolation(e)) throw numberTaken();
        throw e;
      });
    req.audit = {
      entity: 'floor',
      entityId: floor.id,
      details: {
        number: floor.number,
        ...(active.id ? { branchId: active.id } : {}),
        // The text itself stays out of the journal; its length marks "an address was set".
        ...(floor.shelter ? { shelterLen: { from: 0, to: floor.shelter.length } } : {}),
      },
    };
    return reply.status(201).send(present(floor));
  });

  app.patch('/api/floors/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(floorPatchSchema);
    const scoped = tenantDb(req, db);
    const inActive = branchWhere(await resolveActiveBranch(req, scoped));
    const { floor, before } = await scoped
      .$transaction(async (tx) => {
        // The old shelter is read in the same transaction: the journal compares against it.
        const old = await tx.floor.findFirst({
          where: { id, ...inActive },
          select: { shelter: true },
        });
        if (!old) throw notFound();
        // A DELETE that commits between the read and the write leaves nothing to update.
        const result = await tx.floor.updateMany({ where: { id, ...inActive }, data: body });
        if (result.count === 0) throw notFound();
        const row = await tx.floor.findFirstOrThrow({ where: { id, ...inActive }, select: SELECT });
        return { floor: row, before: old.shelter };
      })
      .catch((e: unknown) => {
        if (isUniqueViolation(e)) throw numberTaken();
        throw e;
      });
    req.audit = {
      entity: 'floor',
      entityId: id,
      details: patchDetails(body, before, floor.shelter),
    };
    return present(floor);
  });

  app.delete('/api/floors/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const scoped = tenantDb(req, db);
    const inActive = branchWhere(await resolveActiveBranch(req, scoped));
    const counts = async (c: Pick<typeof scoped, 'doctor' | 'screen'>) => ({
      doctors: await c.doctor.count({ where: { floorId: id } }),
      screens: await c.screen.count({ where: { floorId: id } }),
    });
    try {
      await scoped.$transaction(async (tx) => {
        if (!(await tx.floor.findFirst({ where: { id, ...inActive }, select: { id: true } }))) {
          throw notFound();
        }
        const used = await counts(tx);
        if (used.doctors + used.screens > 0) throw inUse(used.doctors, used.screens);
        // Doctor/Screen -> Floor is ON DELETE RESTRICT: a row added after the check above makes
        // this fail with a foreign-key violation instead of being silently detached.
        // A concurrent DELETE that committed first leaves count 0: answer 404 and journal nothing.
        const { count } = await tx.floor.deleteMany({ where: { id, ...inActive } });
        if (count === 0) throw notFound();
      });
    } catch (e) {
      if (!isForeignKeyViolation(e)) throw e;
      // Best-effort: the counters are read outside the failed transaction, so they can be a moment
      // stale; they only fill the message.
      const used = await counts(scoped);
      throw inUse(used.doctors, used.screens);
    }
    req.audit = { entity: 'floor', entityId: id };
    return reply.status(204).send();
  });
}
