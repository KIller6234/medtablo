// Multi-tenancy (docs/ARCHITECTURE.md): a Prisma extension that scopes every query of the
// organization-owned models to one organizationId. organizationId comes from the session or
// screen token, never from a request body.
import type { PrismaClient } from './generated/prisma/client.js';
import {
  assertNoRelationWrite,
  assertReadableRelations,
  PLATFORM_ONLY_MODELS,
} from './tenant-relations.js';

/** Client-owned models: every query is scoped by organizationId. */
export const TENANT_MODELS: ReadonlySet<string> = new Set([
  'Floor',
  'Doctor',
  'Language',
  'Screen',
  'ScreenGroup',
  'User',
  'Session',
  'AuditLog',
  'Settings',
  'OrganizationLogo',
  // P2.14 (ADR 0045): the board background picture, one per organization.
  'OrganizationBackground',
  // Read-only here: access is granted only by the platform (ADR 0017).
  'Entitlement',
  'Branch',
  // ADR 0022: tokens are looked up by hash before the organization is known, through the one
  // reviewed unscoped file (auth/unscoped.ts); everything else goes through this client.
  'Invitation',
  'PasswordResetToken',
  // Д5 (ADR 0040): the public read by key goes through widget/unscoped.ts, the rest through here.
  'WidgetKey',
  // P6.7 (ADR 0043): the public read by key goes through public-api/unscoped.ts, the rest through here.
  'ApiKey',
  // P2.13 (ADR 0044): own texts of the mails of the organization.
  'MailTemplate',
  // КК-5 (ADR 0046): the letters about offline screens; the job reads them per organization.
  'OfflineNotifySettings',
  'ScreenOfflineNotice',
  // КК-7 (ADR 0047): the requests of the clinic to the platform team. The notes of the team
  // (SupportNote) and the knowledge base (KbArticle) are platform-only.
  'SupportTicket',
  'SupportMessage',
  'SupportAttachment',
  // СФ-1 (ADR 0049): the own fields of the clinic. The platform schemas are platform-only.
  'CustomField',
  // Product `education` (ADR 0051): the timetable of a school or a university.
  'EduGroup',
  'EduBell',
  'EduLesson',
  'EduSubstitution',
  'EduHoliday',
  'EduSettings',
  // Product `sport` (ADR 0052).
  'SportVenue',
  'SportSection',
  'SportSession',
  'SportChange',
  'SportHoliday',
  'SportSettings',
  // Product `culture` (ADR 0053).
  'CultureVenue',
  'CultureEvent',
  'CultureShow',
  'CultureHoliday',
  'CultureSettings',
  // Product `transport` (ADR 0054).
  'TransportStop',
  'TransportRoute',
  'TransportDeparture',
  'TransportChange',
  'TransportHoliday',
  'TransportSettings',
]);
export { PLATFORM_ONLY_MODELS };
/** Organization columns only the platform writes: the row identity, its addresses and its caps. */
const PLATFORM_ORGANIZATION_COLUMNS = [
  'id',
  'uuid',
  'slug',
  'maxBranches',
  'maxScreens',
  'maxUsers',
  // The seller of the client (ADR 0050): the platform decides it, the clinic never.
  'partnerId',
];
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
  'OrganizationBackground',
  // The education timetable is drawn on the boards (ADR 0051).
  'EduGroup',
  'EduBell',
  'EduLesson',
  'EduSubstitution',
  'EduHoliday',
  'EduSettings',
  // The sport timetable is drawn on the boards (ADR 0052).
  'SportVenue',
  'SportSection',
  'SportSession',
  'SportChange',
  'SportHoliday',
  'SportSettings',
  // The poster is drawn on the boards (ADR 0053).
  'CultureVenue',
  'CultureEvent',
  'CultureShow',
  'CultureHoliday',
  'CultureSettings',
  // The departures are drawn on the boards (ADR 0054).
  'TransportStop',
  'TransportRoute',
  'TransportDeparture',
  'TransportChange',
  'TransportHoliday',
  'TransportSettings',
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
  'ImpersonationTicket',
  'PlatformSetupToken',
  'ApkRelease',
  // Not a board content: the poller tells the boards through the alerts service (`changes.touch`).
  'AlertState',
  // Keys of the website widget: the boards never show them.
  'WidgetKey',
  // Hashes of API keys: the boards never show them.
  'ApiKey',
  // Mail texts are never shown on a board.
  'MailTemplate',
  // Settings and state of the offline letters are never shown on a board.
  'OfflineNotifySettings',
  'ScreenOfflineNotice',
  // Requests, notes, files and articles of the support are never shown on a board.
  'SupportTicket',
  'SupportMessage',
  'SupportAttachment',
  'SupportNote',
  'KbArticle',
  // Field schemas and own fields are a tool of the cabinet and the superadmin; no board shows them (yet).
  'FieldSchema',
  'FieldSchemaRevision',
  'CustomField',
  // Settings of the platform are never shown on a board.
  'PlatformSetting',
  // Partners and their accruals are platform business (ADR 0050).
  'Partner',
  'PartnerAccrual',
  // Group names are a tool of the cabinet; the boards never show them.
  'ScreenGroup',
  'Invitation',
  'PasswordResetToken',
  // Boards do not show branches; a Screen moved between them notifies by itself.
  'Branch',
]);

/**
 * The model of the operation decides: nested writes are refused (tenant-relations.ts). Upsert on Screen is deliberately not exempt from the
 * liveness rule, and a `name`-only Screen update still notifies: the cost is one 304 per screen
 * rename, and a PATCH may carry `floorId` next to `name`.
 */
/**
 * Screen columns the boards never show (liveness, the device report, the cabinet's group): a write
 * touching nothing else never notifies them.
 */
const BOARD_INVISIBLE_SCREEN_FIELDS: ReadonlySet<string> = new Set([
  'lastSeenAt',
  'clientKind',
  'appVersion',
  'groupId',
]);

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

function isBoardInvisible(model: string, operation: string, a: Args): boolean {
  if (model !== 'Screen' || (operation !== 'update' && operation !== 'updateMany')) return false;
  const data = a.data;
  if (!data || typeof data !== 'object') return false;
  const keys = Object.keys(data);
  return keys.length > 0 && keys.every((k) => BOARD_INVISIBLE_SCREEN_FIELDS.has(k));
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

/** Keys an update through the tenant client must not carry (tenant, identity, platform columns). */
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

function assertClientActor(data: unknown): void {
  for (const row of Array.isArray(data) ? data : [data]) {
    const { actorType, impersonatedBy } = (row ?? {}) as {
      actorType?: unknown;
      impersonatedBy?: unknown;
    };
    // Such a row is immutable and names a support user: only the platform's writer may set it.
    if (impersonatedBy !== undefined && impersonatedBy !== null) {
      throw new Error('impersonatedBy is not allowed through a tenant-scoped client');
    }
    if (actorType !== undefined && !CLIENT_ACTOR_TYPES.some((t) => t === actorType)) {
      throw new Error(
        `actorType ${String(actorType)} is not allowed through a tenant-scoped client`,
      );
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
            const a = (args ?? {}) as Args & {
              update?: unknown;
              include?: unknown;
              select?: unknown;
              orderBy?: unknown;
              having?: unknown;
            };
            // Notify only after the write succeeded (a rejected write changed nothing).
            const run = async (x: typeof args) => {
              const result = await query(x);
              if (
                WRITE_OPERATIONS.has(operation) &&
                REALTIME_MODELS.has(model) &&
                !isBoardInvisible(model, operation, a)
              ) {
                hooks.onWrite(organizationId);
              }
              return result;
            };
            for (const part of [a.include, a.select, a.where, a.orderBy, a.having]) {
              assertReadableRelations(model, part);
            }
            for (const payload of [a.data, a.create, a.update]) {
              assertNoRelationWrite(model, payload);
            }
            if (model === 'Organization') {
              if (!ORG_ALLOWED.has(operation)) {
                throw new Error(`Operation ${operation} is not allowed on Organization`);
              }
              if (operation === 'update' || operation === 'updateMany') {
                assertNoTenantChange(a.data, PLATFORM_ORGANIZATION_COLUMNS);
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
              assertNoTenantChange(a.data, ['organizationId']);
            }
            if (SCOPED_READ_WRITE.has(operation)) {
              a.where = { ...a.where, organizationId };
            } else if (operation === 'create' || operation === 'createMany') {
              a.data = withOrg(a.data, organizationId);
            } else if (operation === 'upsert') {
              assertNoTenantChange(a.update, ['organizationId']);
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
