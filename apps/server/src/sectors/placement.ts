// What every sector board (education, sport, later culture and transport) needs before it reads its rows: is
// the product granted at all, and which branch does the screen belong to (ADR 0030, 0051, 0052). One place, so
// a new product cannot get these rules slightly different.
import { branchWhere, FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';
import type { forOrganization } from '../tenant.js';

type Scoped = ReturnType<typeof forOrganization>;

export interface SectorPlacement<Own> {
  branchId: string | null;
  /** The `where` of a branch (NULL = the first branch, never "every branch"). */
  inBranch: ReturnType<typeof branchWhere>;
  /** The row the screen is bound to (a group, a venue), `null` when it is gone or the screen is not bound. */
  own: Own | null;
  /** The branches the access covers (empty = all of them) and the first branch, for a board that shows several (ADR 0056). */
  covered: readonly string[];
  firstId: string | null;
}

/**
 * `undefined` = the board shows "no access": no product access, a returning client's access that has not
 * started yet, or a branch outside the tariff. A screen bound to a row follows the branch of that row, any
 * other screen its own branch.
 */
export async function resolveSectorPlacement<Own extends { branchId: string | null }>(
  scoped: Scoped,
  productCode: string,
  nowMs: number,
  screenBranchId: string | null,
  findOwn: (() => Promise<Own | null>) | null,
  /**
   * A board of every branch the access covers (the all-corpuses screen of a university, ADR 0056): `inBranch` is then
   * the union of those branches (an unassigned row counts for the first one) and a branch outside the access is not an error.
   */
  all = false,
): Promise<SectorPlacement<Own> | undefined> {
  // The access, the bound row and the first branch do not depend on each other: one round trip, not three.
  const [access, own, first] = await Promise.all([
    scoped.entitlement.findFirst({
      where: { productCode, status: { not: 'closed' } },
      select: { startsAt: true, branchIds: true },
    }),
    findOwn ? findOwn() : Promise.resolve<Own | null>(null),
    scoped.branch.findFirst({ orderBy: FIRST_BRANCH_ORDER, select: { id: true } }),
  ]);
  if (!access) return undefined;
  // A returning client's access that has not started shows no timetable (as the cabinet is read-only then,
  // access-mode.ts); the first access of a new client works before its start date (R1.3).
  if (access.startsAt.getTime() > nowMs) {
    const before = await scoped.entitlement.count({ where: { productCode, status: 'closed' } });
    if (before > 0) return undefined;
  }
  const covered = access.branchIds;
  const firstId = first?.id ?? null;
  if (all) {
    const ids = [...covered];
    const where: ReturnType<typeof branchWhere> =
      ids.length === 0
        ? {}
        : {
            OR: [
              ...ids.map((id) => ({ branchId: id })),
              ...(firstId && ids.includes(firstId) ? [{ branchId: null }] : []),
            ],
          };
    return { branchId: null, inBranch: where, own, covered, firstId };
  }
  const rawBranch = own ? own.branchId : screenBranchId;
  const branchId = rawBranch ?? first?.id ?? null;
  if (branchId && covered.length > 0 && !covered.includes(branchId)) {
    return undefined;
  }
  return {
    branchId,
    inBranch: branchWhere({ id: branchId, isFirst: branchId === firstId }),
    own,
    covered,
    firstId,
  };
}
