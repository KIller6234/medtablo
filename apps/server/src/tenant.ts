// Multi-tenancy (docs/ARCHITECTURE.md): a Prisma extension that scopes every query of the
// organization-owned models to one organizationId. organizationId comes from the session or
// screen token, never from a request body.
import type { PrismaClient } from './generated/prisma/client.js';

/** Client-owned models: every query is scoped by organizationId. */
export const TENANT_MODELS: ReadonlySet<string> = new Set([
  'Floor',
  'Doctor',
  'Language',
  'Screen',
  'User',
  'Session',
  'AuditLog',
  'Settings',
  'OrganizationLogo',
  // Read-only here: access is granted only by the platform (ADR 0017).
  'Entitlement',
]);
/**
 * Platform tables (ADR 0017): no organizationId, refused by this client. Platform routes use the
 * plain client. A model that is neither here, in TENANT_MODELS nor Organization is refused too.
 */
export const PLATFORM_ONLY_MODELS: ReadonlySet<string> = new Set([
  'Product',
  'Plan',
  'PlatformUser',
  'PlatformSession',
]);
/** The only journal rows a client may see or write: platform staff and partners stay hidden. */
const CLIENT_ACTOR_TYPES = ['client', 'system'] as const;
/**
 * Realtime classification of EVERY Prisma model (ADR 0012 decision 5). A write to a notifying
 * model changes what the boards show; the other models never do. A test derives the model list
 * from the generated client and fails when a model is in neither set, so adding a table forces a
 * conscious choice.
 */
export const REALTIME_MODELS: ReadonlySet<string> = new Set([
  'Organization',
  'Floor',
  'Doctor',
  'Language',
  'Settings',
  'Screen',
  'OrganizationLogo',
]);
export const REALTIME_IGNORED_MODELS: ReadonlySet<string> = new Set([
  'User',
  'Session',
  'AuditLog',
  // The boards do not show access data yet. When they do (ДП-4), the platform code that changes an
  // entitlement has to publish the change itself: it does not write through this client.
  'Entitlement',
  'Product',
  'Plan',
  'PlatformUser',
  'PlatformSession',
]);

/**
 * The TOP-LEVEL model of an operation decides. A nested write (`floor.update({ data: { doctors:
 * { create } } })`) fires once for Floor; a nested write into a notifying model from a top-level
 * model outside the set (e.g. `user.update` creating a Screen) could NOT notify, so such nesting
 * must not be written (none exists today). Upsert on Screen is deliberately not exempt from the
 * liveness rule, and a `name`-only Screen update still notifies: the cost is one 304 per screen
 * rename, and a PATCH may carry `floorId` next to `name`.
 */
/** Screen columns written by liveness only: a write touching nothing else never notifies. */
const LIVENESS_ONLY_FIELDS: ReadonlySet<string> = new Set(['lastSeenAt']);

const WRITE_OPERATIONS = new Set([
  'create',
  'createMany',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
]);

/**
 * The single "something changed" seam. `onWrite` fires after a content write succeeded (also
 * inside an interactive transaction, before its commit: the caller must publish only after the
 * commit, see realtime/changes.ts). Callers without a request that never write content (auth,
 * audit, liveness, reads) pass NOOP_HOOKS explicitly.
 */
export interface WriteHooks {
  onWrite(organizationId: string): void;
}
export const NOOP_HOOKS: WriteHooks = { onWrite: () => undefined };

function isLivenessOnly(model: string, operation: string, a: Args): boolean {
  if (model !== 'Screen' || (operation !== 'update' && operation !== 'updateMany')) return false;
  const data = a.data;
  if (!data || typeof data !== 'object') return false;
  const keys = Object.keys(data);
  return keys.length > 0 && keys.every((k) => LIVENESS_ONLY_FIELDS.has(k));
}

const READ_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
]);

const SCOPED_READ_WRITE = new Set([
  ...READ_OPERATIONS,
  'update',
  'updateMany',
  'delete',
  'deleteMany',
]);

const APPEND_ONLY_BLOCKED = new Set(['update', 'updateMany', 'delete', 'deleteMany', 'upsert']);

// Organization is the tenant root: through a scoped client it only ever sees its own row.
const ORG_ALLOWED = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
]);

type Args = { where?: Record<string, unknown>; data?: unknown; create?: unknown };

/** Keys that would move a row to another tenant (or re-key it) through an update. */
function assertNoTenantChange(data: unknown, keys: string[]): void {
  const rows = Array.isArray(data) ? data : [data];
  for (const row of rows) {
    if (row && typeof row === 'object' && keys.some((k) => k in row)) {
      throw new Error(`Changing ${keys.join('/')} is not allowed through a tenant-scoped client`);
    }
  }
}

/** Adds a condition under AND, so nothing the caller filtered by can widen the result. */
function restrictTo(where: Record<string, unknown> | undefined, condition: object) {
  const and = where?.AND;
  return { ...where, AND: [...(Array.isArray(and) ? and : and ? [and] : []), condition] };
}

/** A relation read skips the model's own filter, so the journal must not be reached that way. */
function touchesJournalRelation(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(
    ([key, inner]) => key === 'auditLogs' || touchesJournalRelation(inner),
  );
}

function assertClientActor(data: unknown): void {
  for (const row of Array.isArray(data) ? data : [data]) {
    const actorType = (row as { actorType?: unknown } | undefined)?.actorType;
    if (actorType !== undefined && !CLIENT_ACTOR_TYPES.some((t) => t === actorType)) {
      throw new Error(`actorType ${String(actorType)} is not allowed through a tenant-scoped client`);
    }
  }
}

function withOrg<T>(data: T, organizationId: string): T {
  const add = (row: unknown) => ({ ...(row as object), organizationId });
  return (Array.isArray(data) ? data.map(add) : add(data)) as T;
}

// Lookups that happen BEFORE the organization is known (Session by tokenHash, Screen by
// tokenHash or pairCode) cannot use this extension: they go through a dedicated, explicitly
// unscoped repo path using the plain client, and resolve organizationId from the found row.
// Raw SQL ($queryRaw/$executeRaw) bypasses the extension and is forbidden outside those exceptions.
// The extension does not verify that a referenced floorId belongs to the same organization;
// the repo layer must check it (see docs/ARCHITECTURE.md).
export function forOrganization(client: PrismaClient, organizationId: string, hooks: WriteHooks) {
  if (!organizationId) throw new Error('organizationId is required');
  return client
    .$extends({
      name: 'tenant',
      query: {
        $allModels: {
          $allOperations({ model, operation, args, query }) {
            const a = (args ?? {}) as Args & { update?: unknown };
            // Notify only after the write succeeded (a rejected write changed nothing).
            const run = async (x: typeof args) => {
              const result = await query(x);
              if (
                WRITE_OPERATIONS.has(operation) &&
                REALTIME_MODELS.has(model) &&
                !isLivenessOnly(model, operation, a)
              ) {
                hooks.onWrite(organizationId);
              }
              return result;
            };
            const { include, select, where, orderBy } = a as Record<string, unknown>;
            if ([include, select, where, orderBy].some(touchesJournalRelation)) {
              throw new Error('The journal is read only through the AuditLog model');
            }
            if (model === 'Organization') {
              if (!ORG_ALLOWED.has(operation)) {
                throw new Error(`Operation ${operation} is not allowed on Organization`);
              }
              if (operation === 'update' || operation === 'updateMany') {
                // Relations too: a nested write would pass by the rules of those models.
                assertNoTenantChange(a.data, ['id', 'entitlements', 'auditLogs']);
              }
              a.where = restrictTo(a.where, { id: organizationId });
              return run(a as typeof args);
            }
            if (!TENANT_MODELS.has(model)) {
              throw new Error(`${model} is platform-only: not available to a tenant-scoped client`);
            }
            if (model === 'Entitlement' && !READ_OPERATIONS.has(operation)) {
              throw new Error(`Operation ${operation} is not allowed on Entitlement (read-only)`);
            }
            if (model === 'AuditLog') {
              if (APPEND_ONLY_BLOCKED.has(operation)) {
                // Append-only; retention cleanup uses the plain (unscoped) client explicitly.
                throw new Error(`Operation ${operation} is not allowed on AuditLog (append-only)`);
              }
              if (READ_OPERATIONS.has(operation)) {
                a.where = restrictTo(a.where, { actorType: { in: [...CLIENT_ACTOR_TYPES] } });
              } else {
                assertClientActor(a.data);
              }
            }
            if (operation === 'update' || operation === 'updateMany') {
              assertNoTenantChange(a.data, ['organizationId', 'organization']);
            }
            if (SCOPED_READ_WRITE.has(operation)) {
              a.where = { ...a.where, organizationId };
            } else if (operation === 'create' || operation === 'createMany') {
              a.data = withOrg(a.data, organizationId);
            } else if (operation === 'upsert') {
              assertNoTenantChange(a.update, ['organizationId', 'organization']);
              a.where = { ...a.where, organizationId };
              a.create = withOrg(a.create, organizationId);
            } else {
              throw new Error(`Operation ${operation} is not allowed on tenant-scoped ${model}`);
            }
            return run(a as typeof args);
          },
        },
      },
    })
    .$extends({
      name: 'tenant-notify',
      client: {
        /**
         * For raw SQL writes ($executeRaw/$executeRawUnsafe), which bypass the query extension:
         * call it right after the statement, inside or outside a transaction.
         */
        $markWritten(): void {
          hooks.onWrite(organizationId);
        },
      },
    });
}
