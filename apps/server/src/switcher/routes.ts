// The product/branch switcher of the cabinet (КК-3, ADR 0021): what the signed-in user may pick.
// Read-only and scoped to the organization of the session; the saved choice of the browser comes
// back as a hint and is checked here, never trusted.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guard } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { validate } from '../http-errors.js';
import { CLIENT_PRODUCT } from '../platform/entitlements/index.js';
import { intersectBranches, userBranchLimit } from './active-branch.js';

const OPEN_STATUSES = ['trial', 'active', 'past_due', 'suspended'] as const;

const query = z.object({
  product: z.string().max(64).optional(),
  branch: z.string().max(64).optional(),
});

export interface SwitcherView {
  products: { code: string; name: string }[];
  branches: { id: string; name: string; address: string }[];
  /** `productCode` is null when the organization has records but none is open (nothing to pick). */
  selected: { productCode: string | null; branchId: string | null };
  /** More branches exist than the list holds (MAX_BRANCHES). */
  truncated: boolean;
}

/** The list is for a header picker, not a directory: a bound keeps the answer small. */
export const MAX_BRANCHES = 200;

export function registerSwitcher(app: FastifyInstance, deps: { db: PrismaClient }): void {
  const { db } = deps;

  app.get('/api/switcher', { onRequest: guard() }, async (req): Promise<SwitcherView> => {
    const organizationId = req.auth!.user.organizationId;
    const hint = validate(req).query(query);

    const [grants, all, branches] = await Promise.all([
      db.entitlement.findMany({
        where: { organizationId, status: { in: [...OPEN_STATUSES] } },
        select: { productCode: true, branchIds: true },
      }),
      db.entitlement.count({ where: { organizationId } }),
      db.branch.findMany({
        where: { organizationId },
        select: { id: true, name: true, address: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: MAX_BRANCHES + 1,
      }),
    ]);
    // An organization without any access record behaves as before: the clinic product.
    // Records that are all closed: nothing to pick, and no branch list either.
    if (all > 0 && grants.length === 0) {
      return {
        products: [],
        branches: [],
        selected: { productCode: null, branchId: null },
        truncated: false,
      };
    }
    const codes = all === 0 ? [CLIENT_PRODUCT] : [...new Set(grants.map((g) => g.productCode))];
    const products = await db.product.findMany({
      where: { code: { in: codes } },
      select: { code: true, name: true },
      orderBy: { code: 'asc' },
    });

    const productCode =
      products.find((p) => p.code === hint.product)?.code ?? products[0]?.code ?? null;
    // Empty branchIds = the access covers all branches.
    const covered = grants.find((g) => g.productCode === productCode)?.branchIds ?? [];
    // КК-6: the branches of the account narrow the set further; `null` = no limit at all.
    const limit = intersectBranches(
      covered.length > 0 ? new Set(covered) : null,
      userBranchLimit(req),
    );
    const truncated = branches.length > MAX_BRANCHES;
    const visible = branches.slice(0, MAX_BRANCHES).filter((b) => !limit || limit.has(b.id));
    // The data of the cabinet is filtered by the branch (ADR 0030), so there is always one selected:
    // the saved choice if it is valid, else the oldest branch the access covers (by creation date,
    // exactly what the data routes default to, whatever the length of the list).
    const oldest = await db.branch.findFirst({
      where: { organizationId, ...(limit ? { id: { in: [...limit] } } : {}) },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    const branchId = visible.find((b) => b.id === hint.branch)?.id ?? oldest?.id ?? null;

    return {
      products,
      branches: visible,
      selected: { productCode, branchId },
      truncated,
    };
  });
}
