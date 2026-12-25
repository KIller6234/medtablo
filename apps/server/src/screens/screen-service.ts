import type { ScreenPatch } from '@medtablo/shared';
import type { tenantDb } from '../auth/index.js';
import { assertFloor, floorGone, floorNotFound } from '../floors/lookup.js';
import { AppError } from '../http-errors.js';
import type { BranchScope } from '../switcher/active-branch.js';
import { SCREEN_SELECT } from './present.js';

/**
 * The education part of a patch (ADR 0051): a group must be one of this organization, and a group only
 * goes with the education template (the database also checks it). Going back to the medical board clears it.
 */
async function eduPatch(
  tx: Pick<ReturnType<typeof tenantDb>, 'screen' | 'eduGroup' | 'eduSettings'>,
  id: string,
  body: ScreenPatch,
  scope: BranchScope | null,
) {
  const { template, eduGroupId, eduAllBranches, ...rest } = body;
  if (template === undefined && eduGroupId === undefined && eduAllBranches === undefined) {
    return rest;
  }
  const before = await tx.screen.findFirst({
    where: { id },
    select: { template: true, eduGroupId: true },
  });
  if (!before) throw screenNotFound();
  const next = template ?? before.template;
  // Saving the same template again without a group keeps the group of the screen (the cabinet sends the template only).
  if (eduGroupId === undefined && next === before.template && eduAllBranches === undefined) {
    return { ...rest, ...(template !== undefined ? { template } : {}) };
  }
  const group = next === 'education' ? eduGroupId : null;
  if (eduGroupId && next !== 'education') {
    throw new AppError(400, 'validation_error', 'Група потрібна лише для шаблону «Освіта»');
  }
  // A limited account (КК-6) never binds "all groups": it would show the groups of foreign branches.
  if (scope && next === 'education' && !group) throw allFloorsForbidden();
  if (group) {
    // A group of a foreign branch is "not found", the same as a missing one (like a floor).
    const found = await tx.eduGroup.findFirst({
      where: { id: group, ...(scope ? scope.rows : {}) },
      select: { id: true },
    });
    if (!found) throw new AppError(404, 'group_not_found', 'Групу не знайдено');
  }
  const groupChanged = group !== undefined || template !== undefined;
  // The group the screen has after the patch decides whether it can show every corpus (ADR 0056).
  const groupAfter = groupChanged ? (group ?? null) : before.eduGroupId;
  let all: boolean | undefined;
  if (eduAllBranches === true) {
    if (next !== 'education' || groupAfter) {
      throw new AppError(
        400,
        'validation_error',
        'Усі корпуси потрібні лише для шаблону «Освіта» без групи',
      );
    }
    if (scope) throw allFloorsForbidden();
    const mode = await tx.eduSettings.findFirst({
      orderBy: { createdAt: 'asc' },
      select: { mode: true },
    });
    if (mode?.mode !== 'higher') {
      throw new AppError(
        400,
        'all_branches_higher_only',
        'Екран усіх корпусів доступний лише для закладу типу «ВНЗ»',
      );
    }
    all = true;
  } else if (eduAllBranches === false || groupAfter || next !== 'education') {
    // A group, another template or an explicit "no" clears it (the database refuses the other combinations).
    all = false;
  } else if (template !== undefined && before.template !== 'education') {
    all = false;
  }
  return {
    ...rest,
    ...(template !== undefined ? { template } : {}),
    // A change of the template without a group resets the group; a group alone keeps the template.
    ...(groupChanged ? { eduGroupId: group ?? null } : {}),
    ...(all !== undefined ? { eduAllBranches: all } : {}),
  };
}

/**
 * The sport part of a patch (ADR 0052), the same rules as the education one: a venue must be one of this
 * organization, goes only with the sport template, and any other template clears it.
 */
async function sportPatch(
  tx: Pick<ReturnType<typeof tenantDb>, 'screen' | 'sportVenue'>,
  id: string,
  want: { template?: ScreenPatch['template']; sportVenueId?: string | null | undefined },
  scope: BranchScope | null,
  data: Record<string, unknown>,
) {
  const { template, sportVenueId } = want;
  if (template === undefined && sportVenueId === undefined) return data;
  const before = await tx.screen.findFirst({ where: { id }, select: { template: true } });
  if (!before) throw screenNotFound();
  const next = template ?? before.template;
  // Saving the same template again without a hall keeps the hall of the screen.
  if (sportVenueId === undefined && next === before.template) {
    return { ...data, ...(template !== undefined ? { template } : {}) };
  }
  const venue = next === 'sport' ? sportVenueId : null;
  if (sportVenueId && next !== 'sport') {
    throw new AppError(400, 'validation_error', 'Зал потрібен лише для шаблону «Спорт»');
  }
  if (scope && next === 'sport' && !venue) throw allFloorsForbidden();
  if (venue) {
    const found = await tx.sportVenue.findFirst({
      where: { id: venue, ...(scope ? scope.rows : {}) },
      select: { id: true },
    });
    if (!found) throw new AppError(404, 'venue_not_found', 'Зал не знайдено');
  }
  return {
    ...data,
    ...(template !== undefined ? { template } : {}),
    ...(venue !== undefined || template !== undefined ? { sportVenueId: venue ?? null } : {}),
  };
}

/** The culture part of a patch (ADR 0053): the same rules as the sport one, for a hall of the culture board. */
async function culturePatch(
  tx: Pick<ReturnType<typeof tenantDb>, 'screen' | 'cultureVenue'>,
  id: string,
  want: { template?: ScreenPatch['template']; cultureVenueId?: string | null | undefined },
  scope: BranchScope | null,
  data: Record<string, unknown>,
) {
  const { template, cultureVenueId } = want;
  if (template === undefined && cultureVenueId === undefined) return data;
  const before = await tx.screen.findFirst({ where: { id }, select: { template: true } });
  if (!before) throw screenNotFound();
  const next = template ?? before.template;
  // Saving the same template again without a hall keeps the hall of the screen.
  if (cultureVenueId === undefined && next === before.template) {
    return { ...data, ...(template !== undefined ? { template } : {}) };
  }
  const venue = next === 'culture' ? cultureVenueId : null;
  if (cultureVenueId && next !== 'culture') {
    throw new AppError(400, 'validation_error', 'Зал потрібен лише для шаблону «Культура»');
  }
  if (scope && next === 'culture' && !venue) throw allFloorsForbidden();
  if (venue) {
    const found = await tx.cultureVenue.findFirst({
      where: { id: venue, ...(scope ? scope.rows : {}) },
      select: { id: true },
    });
    if (!found) throw new AppError(404, 'venue_not_found', 'Зал не знайдено');
  }
  return {
    ...data,
    ...(template !== undefined ? { template } : {}),
    ...(venue !== undefined || template !== undefined ? { cultureVenueId: venue ?? null } : {}),
  };
}

/** The transport part of a patch (ADR 0054): the same rules as the culture one, for a stop of the departures board. */
async function transportPatch(
  tx: Pick<ReturnType<typeof tenantDb>, 'screen' | 'transportStop'>,
  id: string,
  want: { template?: ScreenPatch['template']; transportStopId?: string | null | undefined },
  scope: BranchScope | null,
  data: Record<string, unknown>,
) {
  const { template, transportStopId } = want;
  if (template === undefined && transportStopId === undefined) return data;
  const before = await tx.screen.findFirst({ where: { id }, select: { template: true } });
  if (!before) throw screenNotFound();
  const next = template ?? before.template;
  // Saving the same template again without a stop keeps the stop of the screen.
  if (transportStopId === undefined && next === before.template) {
    return { ...data, ...(template !== undefined ? { template } : {}) };
  }
  const stop = next === 'transport' ? transportStopId : null;
  if (transportStopId && next !== 'transport') {
    throw new AppError(400, 'validation_error', 'Зупинка потрібна лише для шаблону «Транспорт»');
  }
  if (scope && next === 'transport' && !stop) throw allFloorsForbidden();
  if (stop) {
    const found = await tx.transportStop.findFirst({
      where: { id: stop, ...(scope ? scope.rows : {}) },
      select: { id: true },
    });
    if (!found) throw new AppError(404, 'stop_not_found', 'Зупинку не знайдено');
  }
  return {
    ...data,
    ...(template !== undefined ? { template } : {}),
    ...(stop !== undefined || template !== undefined ? { transportStopId: stop ?? null } : {}),
  };
}

export const screenNotFound = () => new AppError(404, 'not_found', 'Екран не знайдено');

/** A limited account (КК-6) cannot bind a screen to "all floors": it would show foreign branches. */
export const allFloorsForbidden = () =>
  new AppError(
    403,
    'branch_forbidden',
    'Ваш доступ обмежений філіями: виберіть поверх своєї філії',
  );

/**
 * The screens a limited account may see and change: bound to a floor of its branches, and not
 * assigned to a foreign branch. A screen of all floors shows every branch, so it is not among them.
 */
export async function screenWhere(
  scoped: Pick<ReturnType<typeof tenantDb>, 'floor'>,
  scope: BranchScope | null,
) {
  if (!scope) return {};
  const floors = await scoped.floor.findMany({ where: scope.rows, select: { id: true } });
  return {
    floorId: { in: floors.map((f) => f.id) },
    OR: [{ branchId: null }, { branchId: { in: scope.ids } }],
  };
}

/** The target floor of a limited account: one of its own branches, never "all floors". */
export async function assertScreenFloor(
  scoped: Pick<ReturnType<typeof tenantDb>, 'floor'>,
  floorId: string | null,
  scope: BranchScope | null,
): Promise<void> {
  if (!scope) {
    if (floorId) await assertFloor(scoped, floorId);
    return;
  }
  if (!floorId) throw allFloorsForbidden();
  const found = await scoped.floor.findFirst({
    where: { id: floorId, ...scope.rows },
    select: { id: true },
  });
  if (!found) throw floorNotFound();
}

/**
 * Renames / moves a screen. Check and write share one transaction. `floorChanged` is true when the
 * screen is now on another floor than before (its open socket must reconnect).
 */
export function patchScreen(
  scoped: ReturnType<typeof tenantDb>,
  id: string,
  body: ScreenPatch,
  scope: BranchScope | null = null,
) {
  return scoped
    .$transaction(async (tx) => {
      const own = await screenWhere(tx, scope);
      // A foreign screen is "not found" before anything about the body is checked.
      if (scope && !(await tx.screen.findFirst({ where: { id, ...own }, select: { id: true } }))) {
        throw screenNotFound();
      }
      if (body.floorId !== undefined) await assertScreenFloor(tx, body.floorId, scope);
      const { sportVenueId, cultureVenueId, transportStopId, ...withoutSector } = body;
      const data = await transportPatch(
        tx,
        id,
        { template: body.template, transportStopId },
        scope,
        await culturePatch(
          tx,
          id,
          { template: body.template, cultureVenueId },
          scope,
          await sportPatch(
            tx,
            id,
            { template: body.template, sportVenueId },
            scope,
            await eduPatch(tx, id, withoutSector, scope),
          ),
        ),
      );
      const before =
        body.floorId !== undefined
          ? await tx.screen.findFirst({ where: { id }, select: { floorId: true } })
          : null;
      // A DELETE that commits between the lookup and the write leaves nothing to update.
      const { count } = await tx.screen.updateMany({ where: { id, ...own }, data });
      if (count === 0) throw screenNotFound();
      const row = await tx.screen.findFirstOrThrow({ where: { id }, select: SCREEN_SELECT });
      return { row, floorChanged: before !== null && before.floorId !== row.floorId };
    })
    .catch(floorGone);
}

/**
 * Unpair: the token hash is cleared, the row (name, floor, history) stays. One guarded write, so
 * of parallel calls exactly one has `wasPaired`. `oldHash` lets the caller forget the token.
 */
export function unpairScreen(
  scoped: ReturnType<typeof tenantDb>,
  id: string,
  scope: BranchScope | null = null,
) {
  return scoped.$transaction(async (tx) => {
    const own = await screenWhere(tx, scope);
    const before = await tx.screen.findFirst({
      where: { id, ...own },
      select: { tokenHash: true },
    });
    if (!before) throw screenNotFound();
    const { count } = await tx.screen.updateMany({
      where: { id, tokenHash: { not: null } },
      data: { tokenHash: null },
    });
    const row = await tx.screen.findFirstOrThrow({ where: { id }, select: SCREEN_SELECT });
    return { row, wasPaired: count > 0, oldHash: count > 0 ? before.tokenHash : null };
  });
}
