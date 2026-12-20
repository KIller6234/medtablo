// Screen groups and bulk actions (P3.9). A group is a name shared by the whole clinic: it filters
// the list and is a target of bulk actions, nothing else. A bulk action changes every listed screen
// or none: a screen the account may not see (another organization, КК-6) makes the whole call 404.
import {
  SCREEN_LIMITS,
  screenBulkFloorSchema,
  screenBulkGroupSchema,
  screenBulkUnpairSchema,
  screenGroupBodySchema,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import { floorGone } from '../floors/lookup.js';
import { AppError, validate } from '../http-errors.js';
import { userBranchLimit, userBranchScope, type BranchScope } from '../switcher/active-branch.js';
import { isForeignKeyViolation, isUniqueViolation } from '../tx-errors.js';
import type { AdminRouteDeps } from './routes.js';
import { assertScreenFloor, screenNotFound, screenWhere } from './screen-service.js';

const idParam = z.object({ id: z.string().min(1).max(64) });
const GROUP_SELECT = { id: true, name: true } as const;
/** The journal keeps the count and the first ids: its details are size-capped. */
const JOURNAL_IDS = 60;

const groupNotFound = () => new AppError(404, 'not_found', 'Групу не знайдено');
const groupExists = () => new AppError(409, 'group_exists', 'Група з такою назвою вже є');

export function registerScreenGroupRoutes(app: FastifyInstance, d: AdminRouteDeps): void {
  const write = { onRequest: guard('admin', 'editor') };

  /** A group may hold screens of any branch, so a limited account does not manage groups. */
  const assertManager = (req: FastifyRequest) => {
    if (userBranchLimit(req)) {
      throw new AppError(
        403,
        'branch_forbidden',
        'Групи спільні для всього закладу: ними керує користувач без обмеження філіями',
      );
    }
  };

  /** Case-insensitive duplicate check; the unique index catches an exact-name race. */
  async function saveName<T>(
    scoped: ReturnType<typeof tenantDb>,
    name: string,
    ownId: string | null,
    save: () => Promise<T>,
  ): Promise<T> {
    const same = await scoped.screenGroup.findMany({ select: GROUP_SELECT });
    const key = name.toLocaleLowerCase('uk');
    if (same.some((g) => g.id !== ownId && g.name.toLocaleLowerCase('uk') === key)) {
      throw groupExists();
    }
    return save().catch((e: unknown) => {
      if (isUniqueViolation(e)) throw groupExists();
      throw e;
    });
  }

  app.get('/api/screen-groups', { onRequest: guard() }, async (req) => {
    const items = await tenantDb(req, d.db).screenGroup.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: GROUP_SELECT,
    });
    const canManage = req.auth!.user.role !== 'viewer' && !userBranchLimit(req);
    return { items, canManage };
  });

  app.post('/api/screen-groups', write, async (req, reply) => {
    assertManager(req);
    const { name } = validate(req).body(screenGroupBodySchema);
    const scoped = tenantDb(req, d.db);
    if ((await scoped.screenGroup.count()) >= SCREEN_LIMITS.groupsPerOrganization) {
      throw new AppError(409, 'group_limit', 'Досягнуто ліміт кількості груп екранів');
    }
    const row = await saveName(scoped, name, null, () =>
      scoped.screenGroup.create({ data: { organizationId: '', name }, select: GROUP_SELECT }),
    );
    req.audit = { entity: 'screen-group', action: 'create', entityId: row.id, details: { name } };
    return reply.status(201).send(row);
  });

  app.patch('/api/screen-groups/:id', write, async (req) => {
    assertManager(req);
    const { id } = validate(req).params(idParam);
    const { name } = validate(req).body(screenGroupBodySchema);
    const scoped = tenantDb(req, d.db);
    if (!(await scoped.screenGroup.findFirst({ where: { id }, select: GROUP_SELECT }))) {
      throw groupNotFound();
    }
    const { count } = await saveName(scoped, name, id, () =>
      scoped.screenGroup.updateMany({ where: { id }, data: { name } }),
    );
    if (count === 0) throw groupNotFound();
    req.audit = { entity: 'screen-group', action: 'update', entityId: id, details: { name } };
    return { id, name };
  });

  app.delete('/api/screen-groups/:id', write, async (req, reply) => {
    assertManager(req);
    const { id } = validate(req).params(idParam);
    const name = await tenantDb(req, d.db)
      .$transaction(async (tx) => {
        const group = await tx.screenGroup.findFirst({ where: { id }, select: GROUP_SELECT });
        await tx.screen.updateMany({ where: { groupId: id }, data: { groupId: null } });
        const { count } = await tx.screenGroup.deleteMany({ where: { id } });
        if (!group || count === 0) throw groupNotFound();
        return group.name;
      })
      .catch((e: unknown) => {
        // A screen joined the group between the two statements.
        if (isForeignKeyViolation(e)) {
          throw new AppError(409, 'group_busy', 'Група щойно змінилась, спробуйте ще раз');
        }
        throw e;
      });
    req.audit = { entity: 'screen-group', action: 'delete', entityId: id, details: { name } };
    return reply.status(204).send();
  });

  /** Resolved before the transaction of a bulk change: it reads on its own connection. */
  const branchScope = (req: FastifyRequest) => userBranchScope(req, tenantDb(req, d.db));

  /**
   * The rows of `ids` the account may change, and the predicate that limits it to them. Every id
   * must be among them: otherwise nothing is done. The change itself repeats the predicate and
   * checks its count (`allChanged`), so a row lost in between rolls everything back.
   */
  async function ownRows(
    tx: Pick<ReturnType<typeof tenantDb>, 'floor' | 'screen'>,
    scope: BranchScope | null,
    ids: string[],
  ) {
    const where = { AND: [{ id: { in: ids } }, await screenWhere(tx, scope)] };
    const rows = await tx.screen.findMany({
      where,
      select: { id: true, floorId: true, tokenHash: true },
    });
    if (rows.length !== ids.length) throw screenNotFound();
    return { rows, where };
  }

  const allChanged = ({ count }: { count: number }, ids: string[]) => {
    if (count !== ids.length) throw screenNotFound();
  };

  const journal = (
    req: FastifyRequest,
    action: string,
    ids: string[],
    extra: Record<string, unknown> = {},
  ) => {
    req.audit = {
      entity: 'screen',
      action,
      details: { count: ids.length, ...extra, screenIds: ids.slice(0, JOURNAL_IDS) },
    };
  };

  app.post('/api/screens/bulk/floor', write, async (req) => {
    const body = validate(req).body(screenBulkFloorSchema);
    const ids = [...new Set(body.ids)];
    const scope = await branchScope(req);
    const moved = await tenantDb(req, d.db)
      .$transaction(async (tx) => {
        const { rows, where } = await ownRows(tx, scope, ids);
        await assertScreenFloor(tx, body.floorId, scope);
        allChanged(await tx.screen.updateMany({ where, data: { floorId: body.floorId } }), ids);
        return rows.filter((r) => r.floorId !== body.floorId).map((r) => r.id);
      })
      .catch(floorGone);
    // Same as PATCH: a screen on another floor reconnects and refetches.
    for (const id of moved) req.server.realtime.closeScreenForRebind(id);
    if (moved.length > 0) journal(req, 'screen.bulk_move', ids, { floorId: body.floorId });
    else req.audit = { skip: true };
    return { changed: moved.length };
  });

  app.post('/api/screens/bulk/group', write, async (req) => {
    const body = validate(req).body(screenBulkGroupSchema);
    const ids = [...new Set(body.ids)];
    const { groupId } = body;
    const scope = await branchScope(req);
    await tenantDb(req, d.db)
      .$transaction(async (tx) => {
        const { where } = await ownRows(tx, scope, ids);
        if (groupId !== null) {
          const found = await tx.screenGroup.findFirst({ where: { id: groupId } });
          if (!found) throw groupNotFound();
        }
        allChanged(await tx.screen.updateMany({ where, data: { groupId } }), ids);
      })
      .catch((e: unknown) => {
        if (isForeignKeyViolation(e)) throw groupNotFound();
        throw e;
      });
    journal(req, 'screen.bulk_group', ids, { groupId });
    return { changed: ids.length };
  });

  // Administrator/owner only, like the single unpair: it takes TVs off the wall.
  app.post('/api/screens/bulk/unpair', { onRequest: guard('admin') }, async (req) => {
    const ids = [...new Set(validate(req).body(screenBulkUnpairSchema).ids)];
    const scope = await branchScope(req);
    const revoked = await tenantDb(req, d.db).$transaction(async (tx) => {
      const { rows, where } = await ownRows(tx, scope, ids);
      const paired = rows.filter((r) => r.tokenHash !== null);
      // Every listed row, paired or not: the count then tells whether one of them was lost.
      if (paired.length > 0) {
        allChanged(await tx.screen.updateMany({ where, data: { tokenHash: null } }), ids);
      }
      return paired;
    });
    for (const r of revoked) {
      d.known.delete(r.tokenHash!);
      req.server.realtime.closeScreen(r.id);
      d.liveness.drop(r.id);
    }
    if (revoked.length > 0) journal(req, 'screen.bulk_unpair', ids, { unpaired: revoked.length });
    else req.audit = { skip: true };
    return { changed: revoked.length };
  });
}
