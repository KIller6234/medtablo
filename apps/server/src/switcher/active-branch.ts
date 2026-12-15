// The active branch of a cabinet request (R2.3, ADR 0030). The browser sends the choice of the
// switcher in `X-Branch-Id`; it is a HINT that is checked here against the branches of the
// organization of the session, never trusted. Without the header (or with the switcher off) the
// first branch of the organization is the active one. An organization without any branch is not
// filtered at all (nothing is created for it silently).
import type { FastifyRequest } from 'fastify';
import type { tenantDb } from '../auth/index.js';
import { AppError } from '../http-errors.js';
import { CLIENT_PRODUCT } from '../platform/entitlements/index.js';

export const BRANCH_HEADER = 'x-branch-id';
const MAX_ID = 64;

export interface ActiveBranch {
  /** null = the organization has no branches: no filter, rows are written without a branch. */
  id: string | null;
  /** The active branch is the oldest one: rows that were never assigned (NULL) belong to it. */
  isFirst: boolean;
}

export const branchNotFound = () => new AppError(400, 'branch_not_found', 'Філію не знайдено');

type BranchDb = Pick<ReturnType<typeof tenantDb>, 'branch' | 'entitlement'>;

/** The oldest branch is "first"; the backfill migration uses the same order. */
export const FIRST_BRANCH_ORDER = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

/** A header bound: an organization has a handful of branches, never thousands. */
const MAX_BRANCHES_READ = 1000;
const OPEN = ['trial', 'active', 'past_due', 'suspended'] as const;

function hintOf(req: FastifyRequest): string | null {
  const raw = req.headers[BRANCH_HEADER];
  if (raw === undefined) return null;
  if (typeof raw !== 'string') throw branchNotFound();
  const value = raw.trim();
  if (value === '') return null;
  if (value.length > MAX_ID) throw branchNotFound();
  return value;
}

/**
 * Branches the access of the clinic covers: `null` = all of them (no open access record, or one
 * that covers every branch, which is an empty `branchIds`); else the union of the sets.
 */
async function coveredBranchIds(scoped: BranchDb): Promise<Set<string> | null> {
  const grants = await scoped.entitlement.findMany({
    where: { productCode: CLIENT_PRODUCT, status: { in: [...OPEN] } },
    select: { branchIds: true },
  });
  if (grants.length === 0 || grants.some((g) => g.branchIds.length === 0)) return null;
  return new Set(grants.flatMap((g) => g.branchIds));
}

/**
 * `scoped` is the tenant client of the request: a branch of another organization is simply not in
 * its list, so a foreign id is refused with the same answer as an unknown one. A branch outside the
 * set the access covers (`Entitlement.branchIds`) is refused the same way. Without a header the
 * default is the first branch the access covers; `isFirst` still means "the oldest of the
 * organization", because that is where an unassigned (NULL) row belongs.
 */
export async function resolveActiveBranch(
  req: FastifyRequest,
  scoped: BranchDb,
): Promise<ActiveBranch> {
  const hint = hintOf(req);
  const [all, covered] = await Promise.all([
    scoped.branch.findMany({
      orderBy: FIRST_BRANCH_ORDER,
      select: { id: true },
      take: MAX_BRANCHES_READ,
    }),
    coveredBranchIds(scoped),
  ]);
  const oldest = all[0]?.id ?? null;
  const allowed = covered ? all.filter((b) => covered.has(b.id)) : all;
  const chosen = hint === null ? allowed[0] : allowed.find((b) => b.id === hint);
  // An access that covers no existing branch gives no access to the data of any branch.
  if ((hint !== null || (all.length > 0 && covered)) && !chosen) throw branchNotFound();
  const id = chosen?.id ?? null;
  return { id, isFirst: id === oldest };
}

export interface BranchWhere {
  OR?: { branchId: string | null }[];
  branchId?: string;
}

/** `where` of a Floor/Doctor query: the active branch (an unassigned row counts as the first). */
export function branchWhere(active: ActiveBranch): BranchWhere {
  if (active.id === null) return {};
  return active.isFirst
    ? { OR: [{ branchId: active.id }, { branchId: null }] }
    : { branchId: active.id };
}

/** Does a row with this `branchId` belong to the active branch? (same rule as `branchWhere`) */
export function inBranch(active: ActiveBranch, rowBranchId: string | null): boolean {
  if (active.id === null) return true;
  return rowBranchId === active.id || (active.isFirst && rowBranchId === null);
}
