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

type Args = { where?: Record<string, unknown>; data?: unknown; create?: unknown };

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
          if (!TENANT_MODELS.has(model)) return query(args);
          const a = (args ?? {}) as Args;
          if (SCOPED_READ_WRITE.has(operation)) {
            a.where = { ...a.where, organizationId };
          } else if (operation === 'create' || operation === 'createMany') {
            a.data = withOrg(a.data, organizationId);
          } else if (operation === 'upsert') {
            const u = a as Args & { update?: unknown };
            u.where = { ...u.where, organizationId };
            u.create = withOrg(u.create, organizationId);
          } else {
            throw new Error(`Operation ${operation} is not allowed on tenant-scoped ${model}`);
          }
          return query(a as typeof args);
        },
      },
    },
  });
}
