import {
  DOCTOR_LIMITS,
  doctorCreateSchema,
  doctorListQuerySchema,
  doctorPatchSchema,
  doctorReorderSchema,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '../generated/prisma/client.js';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { assertFloor, floorGone } from '../floors/lookup.js';
import { branchWhere, resolveActiveBranch } from '../switcher/active-branch.js';

const idParam = z.object({ id: z.string().min(1).max(64) });

const SELECT = {
  id: true,
  floorId: true,
  spec: true,
  name: true,
  cabinet: true,
  hours: true,
  note: true,
  isOff: true,
  sortOrder: true,
} as const;

const notFound = () => new AppError(404, 'not_found', 'Лікаря не знайдено');
type Db = ReturnType<typeof tenantDb>;
/** The scoped client or the one handed to an interactive transaction: both expose `doctor`. */
type DoctorDb = Pick<Db, 'doctor'>;

async function nextSortOrder(scoped: DoctorDb, floorId: string): Promise<number> {
  const max = await scoped.doctor.aggregate({ where: { floorId }, _max: { sortOrder: true } });
  return (max._max.sortOrder ?? -1) + 1;
}

export async function registerDoctorRoutes(app: FastifyInstance, db: PrismaClient): Promise<void> {
  const write = { onRequest: guard('admin', 'editor') };

  // Search is done in memory: an organization has tens to hundreds of doctors, and a JS
  // case-insensitive match (uk locale) does not depend on the database collation for Cyrillic.
  app.get('/api/doctors', { onRequest: guard() }, async (req, reply) => {
    const q = validate(req).query(doctorListQuerySchema);
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    const rows = await scoped.doctor.findMany({
      where: { ...branchWhere(active), ...(q.floorId ? { floorId: q.floorId } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
    const needle = q.q?.toLocaleLowerCase('uk');
    const items = needle
      ? rows.filter((d) =>
          [d.spec, d.name, d.cabinet].some((v) => v.toLocaleLowerCase('uk').includes(needle)),
        )
      : rows;
    reply.header('cache-control', 'no-store');
    return { items };
  });

  app.post('/api/doctors', write, async (req, reply) => {
    const body = validate(req).body(doctorCreateSchema);
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    const floor = await assertFloor(scoped, body.floorId, active);
    // Known limit (docs/ARCHITECTURE.md): two concurrent creates can get the same sortOrder; the
    // list order stays deterministic because it falls back to `id`.
    const doctor = await scoped
      .$transaction(async (tx) => {
        if ((await tx.doctor.count()) >= DOCTOR_LIMITS.perOrganization) {
          throw new AppError(409, 'doctor_limit', 'Досягнуто ліміт кількості лікарів закладу');
        }
        const data: Prisma.DoctorUncheckedCreateInput = {
          ...body,
          organizationId: '', // overwritten by the tenant extension
          // The doctor sits in the branch of the floor.
          branchId: floor.branchId,
          sortOrder: await nextSortOrder(tx, body.floorId),
        };
        return tx.doctor.create({ data, select: SELECT });
      })
      .catch(floorGone);
    req.audit = {
      entity: 'doctor',
      entityId: doctor.id,
      details: { floorId: body.floorId, ...(floor.branchId ? { branchId: floor.branchId } : {}) },
    };
    return reply.status(201).send(doctor);
  });

  app.patch('/api/doctors/:id', write, async (req) => {
    const { id } = validate(req).params(idParam);
    const body = validate(req).body(doctorPatchSchema);
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    const inActive = branchWhere(active);
    const doctor = await scoped
      .$transaction(async (tx) => {
        // Read the current floor and check the target inside the transaction: no gap in which
        // the floor can disappear between the check and the write.
        const current = await tx.doctor.findFirst({
          where: { id, ...inActive },
          select: { id: true, floorId: true },
        });
        if (!current) throw notFound();
        const data: Prisma.DoctorUncheckedUpdateManyInput = { ...body };
        const movesFloor = body.floorId !== undefined && body.floorId !== current.floorId;
        if (body.floorId !== undefined && !movesFloor) delete data.floorId;
        if (movesFloor) {
          const floor = await assertFloor(tx, body.floorId!, active);
          data.branchId = floor.branchId;
          // A floor change appends to the end of the new floor, computed together with the write.
          data.sortOrder = await nextSortOrder(tx, body.floorId!);
        }
        const result = await tx.doctor.updateMany({ where: { id, ...inActive }, data });
        if (result.count === 0) throw notFound();
        return tx.doctor.findFirstOrThrow({ where: { id, ...inActive }, select: SELECT });
      })
      .catch(floorGone);
    // Field names only: names, notes and hours are personal/free text and stay out of the journal.
    req.audit = { entity: 'doctor', entityId: id, details: { fields: Object.keys(body).sort() } };
    return doctor;
  });

  app.delete('/api/doctors/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParam);
    const scoped = tenantDb(req, db);
    const inActive = branchWhere(await resolveActiveBranch(req, scoped));
    const result = await scoped.doctor.deleteMany({ where: { id, ...inActive } });
    if (result.count === 0) throw notFound();
    req.audit = { entity: 'doctor', entityId: id };
    return reply.status(204).send();
  });

  // Declared as a static route: it wins over `/api/doctors/:id` for POST (there is no POST :id).
  app.post('/api/doctors/reorder', write, async (req, reply) => {
    const body = validate(req).body(doctorReorderSchema);
    const scoped = tenantDb(req, db);
    const active = await resolveActiveBranch(req, scoped);
    await assertFloor(scoped, body.floorId, active);
    await scoped.$transaction(
      async (tx) => {
        const found = await tx.doctor.findMany({
          // A doctor of another branch is "not found", like an unknown id.
          where: { id: { in: body.ids }, ...branchWhere(active) },
          select: { id: true, floorId: true, sortOrder: true },
        });
        if (found.length !== body.ids.length) throw notFound();
        if (found.some((d) => d.floorId !== body.floorId)) {
          throw new AppError(400, 'wrong_floor', 'Лікарі мають належати одному поверху');
        }
        const total = await tx.doctor.count({ where: { floorId: body.floorId } });
        if (total !== body.ids.length) {
          throw new AppError(409, 'reorder_conflict', 'Список лікарів змінився. Оновіть сторінку.');
        }
        const current = new Map(found.map((d) => [d.id, d.sortOrder]));
        for (const [index, id] of body.ids.entries()) {
          if (current.get(id) !== index) {
            await tx.doctor.updateMany({ where: { id }, data: { sortOrder: index } });
          }
        }
      },
      { timeout: 15_000 },
    );
    req.audit = {
      entity: 'doctor',
      action: 'reorder',
      details: { floorId: body.floorId, count: body.ids.length },
    };
    return reply.status(204).send();
  });
}
