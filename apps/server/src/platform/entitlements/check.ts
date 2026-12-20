// The only place that reads the status, limits, options and branches of an access (ADR 0017, 0019).
// The alerts service never calls it; the boards' alert block is filtered by `state` (ДП-5).
import type { PrismaClient } from '../../db.js';
import type { EntitlementStatus } from '../../generated/prisma/enums.js';
import { forOrganization, NOOP_HOOKS } from '../../tenant.js';
import { cached } from './cache.js';

export const ENTITLEMENT_OPTIONS = ['queue', 'widget', 'api', 'branding'] as const;
export type EntitlementOption = (typeof ENTITLEMENT_OPTIONS)[number];
export type LimitKind = 'screens' | 'branches' | 'users';
export type EntitlementNeed =
  'read' | 'write' | `option:${EntitlementOption}` | `limit:${LimitKind}`;
export type DenialReason =
  | 'no_access'
  | 'not_started'
  | 'suspended'
  | 'closed'
  | 'limit_reached'
  | 'option_disabled'
  | 'branch_not_allowed';
/** `limit` comes with `limit_reached`: the number the message shows. */
export type CheckResult = { ok: true } | { ok: false; reason: DenialReason; limit?: number };

/** What a `limit:*` need counts; a tenant-scoped client or transaction fits. */
export interface UsageCounter {
  screen: { count(): PromiseLike<number> };
  branch: { count(): PromiseLike<number> };
  user: { count(): PromiseLike<number> };
}

export interface CheckContext {
  /** A row without a branch is not restricted by branch access (ADR 0019). */
  branchId?: string | null;
  /** Count inside the caller's serializable transaction, so parallel creations cannot both pass. */
  db?: UsageCounter;
}

interface Access {
  status: EntitlementStatus;
  startsAt: Date;
  endsAt: Date | null;
  limits: unknown;
  options: string[];
  branchIds: string[];
  productCode: string;
}

interface Snapshot {
  caps: Record<LimitKind, number | null>;
  rows: Access[];
}

export interface AccessState {
  status: EntitlementStatus | 'none';
  startsAt: Date | null;
  endsAt: Date | null;
}

const deny = (reason: DenialReason): CheckResult => ({ ok: false, reason });

/** The stricter of the organization cap and the entitlement limit; undefined = unlimited. */
function effectiveLimit(cap: number | null, limits: unknown, kind: LimitKind): number | undefined {
  const granted = (limits as Partial<Record<LimitKind, unknown>> | undefined)?.[kind];
  const set = [cap, granted].filter((v): v is number => typeof v === 'number');
  return set.length ? Math.min(...set) : undefined;
}

const usage = (db: UsageCounter, kind: LimitKind) =>
  kind === 'screens' ? db.screen.count() : kind === 'users' ? db.user.count() : db.branch.count();

export interface EntitlementsDeps {
  db: PrismaClient;
  clock?: () => number;
}

export function createEntitlements({ db, clock = Date.now }: EntitlementsDeps) {
  const scoped = (organizationId: string) => forOrganization(db, organizationId, NOOP_HOOKS);

  const snapshot = (organizationId: string): Promise<Snapshot> =>
    cached(organizationId, clock(), async () => {
      const client = scoped(organizationId);
      const org = await client.organization.findFirst({
        select: { maxScreens: true, maxBranches: true, maxUsers: true },
      });
      const rows = await client.entitlement.findMany({
        select: {
          productCode: true,
          status: true,
          startsAt: true,
          endsAt: true,
          limits: true,
          options: true,
          branchIds: true,
        },
      });
      return {
        caps: {
          screens: org?.maxScreens ?? null,
          branches: org?.maxBranches ?? null,
          users: org?.maxUsers ?? null,
        },
        rows,
      };
    });

  return {
    /** Reads into the cache, so a `check` inside a transaction needs no second connection. */
    async preload(organizationId: string): Promise<void> {
      await snapshot(organizationId);
    },

    /**
     * The status the cabinet shows (banners, read-only mode): the open row, else the latest closed
     * one, else `none`. `endsAt` is null without a subscription. Cached like `check`.
     */
    async state(organizationId: string, productCode: string): Promise<AccessState> {
      const { rows } = await snapshot(organizationId);
      const own = rows.filter((r) => r.productCode === productCode);
      const open = own.find((r) => r.status !== 'closed');
      const row =
        open ?? [...own].sort((a, b) => (b.endsAt?.getTime() ?? 0) - (a.endsAt?.getTime() ?? 0))[0];
      if (!row) return { status: 'none', startsAt: null, endsAt: null };
      return { status: row.status, startsAt: row.startsAt, endsAt: row.endsAt };
    },

    /**
     * True when the product had a CLOSED access before the open one (R1.3): a returning client.
     * A not-started access of a returning client is view-only; a first access that starts later is
     * not (the client sets the cabinet up before the start).
     */
    async returning(organizationId: string, productCode: string): Promise<boolean> {
      const { rows } = await snapshot(organizationId);
      return rows.some((r) => r.productCode === productCode && r.status === 'closed');
    },

    /**
     * The options of the open access (ДП-7), whatever its status: a suspended access keeps its
     * options (the cabinet is only read-only). `[]` after a closed access (nothing is on), `null`
     * when the organization has no access record at all (nothing is restricted, ADR 0017).
     * `check(.., 'option:x')` cannot serve here: it answers `suspended` before it looks at options.
     */
    async options(
      organizationId: string,
      productCode: string,
    ): Promise<readonly EntitlementOption[] | null> {
      const { rows } = await snapshot(organizationId);
      const own = rows.filter((r) => r.productCode === productCode);
      if (own.length === 0) return null;
      const open = own.find((r) => r.status !== 'closed');
      return open ? ENTITLEMENT_OPTIONS.filter((o) => open.options.includes(o)) : [];
    },

    /** Branches the open access covers; empty = all of them (also without an open access). */
    async branchIds(organizationId: string, productCode: string): Promise<readonly string[]> {
      const { rows } = await snapshot(organizationId);
      return (
        rows.find((r) => r.productCode === productCode && r.status !== 'closed')?.branchIds ?? []
      );
    },

    /**
     * The first failing rule wins: branch, limit, closed, no access, not started, suspended,
     * option. A reached limit therefore shows even while the access is closed (the organization cap
     * still holds), suspended or not started.
     */
    async check(
      organizationId: string,
      productCode: string,
      need: EntitlementNeed,
      context: CheckContext = {},
    ): Promise<CheckResult> {
      const { caps, rows } = await snapshot(organizationId);
      const own = rows.filter((r) => r.productCode === productCode);
      // At most one row is not closed (database rule); closed rows are history.
      const access = own.find((r) => r.status !== 'closed');
      const { branchId } = context;
      if (branchId && access?.branchIds.length && !access.branchIds.includes(branchId)) {
        return deny('branch_not_allowed');
      }
      if (need.startsWith('limit:')) {
        const kind = need.slice('limit:'.length) as LimitKind;
        const limit = effectiveLimit(caps[kind], access?.limits, kind);
        if (
          limit !== undefined &&
          (await usage(context.db ?? scoped(organizationId), kind)) >= limit
        ) {
          return { ok: false, reason: 'limit_reached', limit };
        }
      }
      if (!access) return deny(own.length > 0 ? 'closed' : 'no_access');
      if (access.startsAt.getTime() > clock()) return deny('not_started');
      if (access.status === 'suspended' && need !== 'read') return deny('suspended');
      if (need.startsWith('option:') && !access.options.includes(need.slice('option:'.length))) {
        return deny('option_disabled');
      }
      return { ok: true };
    },
  };
}
export type Entitlements = ReturnType<typeof createEntitlements>;
