// Multi-tenancy (docs/ARCHITECTURE.md): a Prisma extension that scopes every query of the
// organization-owned models to one organizationId. organizationId comes from the session or
// screen token, never from a request body.
import type { PrismaClient } from './generated/prisma/client.js';

const TENANT_MODELS = new Set([
  'Floor',
  'Doctor',
  'Language',
  'Screen',
  'User',
  'Session',
  'AuditLog',
  'Settings',
]);
const SCOPED_READ_WRITE = new Set([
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

function restrictTo(where: Record<string, unknown> | undefined, id: string) {
  const and = where?.AND;
  return { ...where, AND: [...(Array.isArray(and) ? and : and ? [and] : []), { id }] };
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
export function forOrganization(client: PrismaClient, organizationId: string) {
  if (!organizationId) throw new Error('organizationId is required');
  return client.$extends({
    name: 'tenant',
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          const a = (args ?? {}) as Args & { update?: unknown };
          if (model === 'Organization') {
            if (!ORG_ALLOWED.has(operation)) {
              throw new Error(`Operation ${operation} is not allowed on Organization`);
            }
            if (operation === 'update' || operation === 'updateMany') {
              assertNoTenantChange(a.data, ['id']);
            }
            a.where = restrictTo(a.where, organizationId);
            return query(a as typeof args);
          }
          if (!TENANT_MODELS.has(model)) return query(args);
          if (model === 'AuditLog' && APPEND_ONLY_BLOCKED.has(operation)) {
            // Append-only; retention cleanup uses the plain (unscoped) client explicitly.
            throw new Error(`Operation ${operation} is not allowed on AuditLog (append-only)`);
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
          return query(a as typeof args);
        },
      },
    },
  });
}
