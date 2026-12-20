// The cabinet side of the website widget (ADR 0040 section 4): admin only, option `widget` (the hook
// of access-mode-options.ts), journal with the last 4 characters of a key.
import { randomBytes } from 'node:crypto';
import {
  PSL_RULES,
  parseWidgetOrigins,
  widgetKeyCreateSchema,
  widgetKeyUpdateSchema,
  WIDGET_LIMITS,
  type WidgetKeyView,
  type WidgetSettings,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { optionDisabled } from '../access-mode-options.js';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { CLIENT_PRODUCT, type Entitlements } from '../platform/entitlements/index.js';
import { branchNotFound, FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';
import { withConflictRetry } from '../tx-errors.js';
import type { WidgetService } from './service.js';

export const newPublicKey = (): string => `wk_${randomBytes(16).toString('base64url')}`;

export interface WidgetKeysDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  service: WidgetService;
  clock: () => number;
  /** Hostnames that are ours and can never be allowed to frame the widget. */
  own: readonly string[];
  /** `PUBLIC_URL`: the origin written into the snippets. */
  publicUrl: string | undefined;
}

const LANGUAGE = { code: true, name: true, enabled: true } as const;
const notFound = () => new AppError(404, 'not_found', 'Ключ не знайдено');

const SELECT = {
  id: true,
  publicKey: true,
  label: true,
  branchId: true,
  allowedOrigins: true,
  createdAt: true,
  lastSeenAt: true,
} as const;

type Row = Omit<WidgetKeyView, 'createdAt' | 'lastSeenAt'> & {
  createdAt: Date;
  lastSeenAt: Date | null;
};
const view = (r: Row): WidgetKeyView => ({
  ...r,
  createdAt: r.createdAt.toISOString(),
  lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
});

export function registerWidgetKeyRoutes(app: FastifyInstance, deps: WidgetKeysDeps): void {
  const { db, entitlements, service, clock, own } = deps;
  const admin = { onRequest: guard('admin') };

  /** The hook lets an organization without any access record through (ADR 0017); the widget does not. */
  async function requireOption(req: FastifyRequest): Promise<void> {
    const enabled = await entitlements.options(req.auth!.user.organizationId, CLIENT_PRODUCT);
    if (!enabled?.includes('widget')) throw optionDisabled('widget');
  }

  /** Branches the access covers, and the first branch of all (floors without one belong to it). */
  async function branchesOf(req: FastifyRequest) {
    const [all, limited] = await Promise.all([
      tenantDb(req, db).branch.findMany({
        orderBy: FIRST_BRANCH_ORDER,
        select: { id: true, name: true },
      }),
      entitlements.branchIds(req.auth!.user.organizationId, CLIENT_PRODUCT),
    ]);
    const covered = limited.length > 0 ? all.filter((b) => limited.includes(b.id)) : all;
    return { covered, first: all[0]?.id ?? null, limited: limited.length > 0 };
  }

  async function checkBranch(req: FastifyRequest, branchId: string | null): Promise<void> {
    if (branchId === null) return;
    if (!(await branchesOf(req)).covered.some((b) => b.id === branchId)) throw branchNotFound();
  }

  function cleanOrigins(list: readonly string[]): string[] {
    const { origins, invalid } = parseWidgetOrigins(list, own, PSL_RULES);
    if (invalid.length > 0) {
      throw new AppError(
        400,
        'invalid_origin',
        `Не вдалося прийняти адресу сайту: ${invalid[0]!.slice(0, 100)}. Потрібно https://ваш-сайт або https://*.ваш-сайт`,
        { invalid },
      );
    }
    return origins;
  }

  const tail = (publicKey: string) => publicKey.slice(-4);
  const journal = (
    req: FastifyRequest,
    verb: string,
    row: Pick<Row, 'id' | 'publicKey' | 'allowedOrigins' | 'branchId'>,
    oldKey?: string,
  ) => {
    req.audit = {
      entity: 'widget',
      action: `widget.key.${verb}`,
      entityId: row.id,
      // Never the whole key; `tail` is not a redacted field name. Short facts first: an oversized
      // record is cut from the end.
      details: {
        tail: tail(row.publicKey),
        ...(oldKey ? { oldTail: tail(oldKey) } : {}),
        branchId: row.branchId,
        allowedOrigins: row.allowedOrigins,
      },
    };
  };

  app.get('/api/widget-keys', admin, async (req, reply): Promise<WidgetSettings> => {
    await requireOption(req);
    const scoped = tenantDb(req, db);
    const [keys, { covered, first, limited }, floors, languages] = await Promise.all([
      scoped.widgetKey.findMany({
        where: { revokedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: SELECT,
      }),
      branchesOf(req),
      scoped.floor.findMany({
        orderBy: { number: 'asc' },
        select: { number: true, name: true, branchId: true },
      }),
      scoped.language.findMany({ orderBy: { code: 'asc' }, select: LANGUAGE }),
    ]);
    const byCode = new Map(languages.map((l) => [l.code, l]));
    const offered = [
      { code: 'uk', name: 'Українська' },
      ...(byCode.get('en')?.enabled === false
        ? []
        : [{ code: 'en', name: byCode.get('en')?.name ?? 'English' }]),
      ...languages
        .filter((l) => l.enabled && l.code !== 'uk' && l.code !== 'en')
        .map((l) => ({ code: l.code, name: l.name })),
    ];
    reply.header('cache-control', 'no-store');
    return {
      origin: deps.publicUrl ?? null,
      keys: keys.map(view),
      branches: covered,
      floors: floors
        .map((f) => ({ ...f, branchId: f.branchId ?? first }))
        .filter((f) => !limited || covered.some((b) => b.id === f.branchId)),
      languages: offered,
    };
  });

  app.post('/api/widget-keys', admin, async (req, reply) => {
    await requireOption(req);
    const body = validate(req).body(widgetKeyCreateSchema);
    if (!body.consent) {
      throw new AppError(
        400,
        'consent_required',
        'Підтвердьте, що заклад отримав згоду лікарів на публікацію ПІБ в інтернеті',
      );
    }
    await checkBranch(req, body.branchId);
    const allowedOrigins = cleanOrigins(body.allowedOrigins);
    const scoped = tenantDb(req, db);
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.widgetKey.count({ where: { revokedAt: null } })) >= WIDGET_LIMITS.keys) {
            throw new AppError(
              409,
              'limit_reached',
              `Не більше ${WIDGET_LIMITS.keys} активних ключів: відкличте непотрібний`,
            );
          }
          return tx.widgetKey.create({
            // organizationId is added by the tenant client.
            data: {
              publicKey: newPublicKey(),
              label: body.label,
              branchId: body.branchId,
              allowedOrigins,
              consentAt: new Date(clock()),
              consentBy: req.auth!.user.id,
            } as never,
            select: SELECT,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    journal(req, 'create', row);
    reply.code(201);
    return view(row);
  });

  app.patch('/api/widget-keys/:id', admin, async (req) => {
    await requireOption(req);
    const { id } = req.params as { id: string };
    const body = validate(req).body(widgetKeyUpdateSchema);
    if (body.branchId !== undefined) await checkBranch(req, body.branchId);
    const scoped = tenantDb(req, db);
    const { count } = await scoped.widgetKey.updateMany({
      where: { id, revokedAt: null },
      data: {
        ...(body.label === undefined ? {} : { label: body.label }),
        ...(body.branchId === undefined ? {} : { branchId: body.branchId }),
        ...(body.allowedOrigins === undefined
          ? {}
          : { allowedOrigins: cleanOrigins(body.allowedOrigins) }),
      },
    });
    const row = count ? await scoped.widgetKey.findFirst({ where: { id }, select: SELECT }) : null;
    if (!row) throw notFound();
    service.forget(row.publicKey);
    journal(req, 'update', row);
    return view(row);
  });

  /** New key with the settings (and the consent) of the old one, which stops working at once. */
  app.post('/api/widget-keys/:id/regenerate', admin, async (req, reply) => {
    await requireOption(req);
    const { id } = req.params as { id: string };
    const scoped = tenantDb(req, db);
    const { old, row } = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const old = await tx.widgetKey.findFirst({ where: { id, revokedAt: null } });
          if (!old) throw notFound();
          await tx.widgetKey.updateMany({
            where: { id },
            data: { revokedAt: new Date(clock()) },
          });
          const row = await tx.widgetKey.create({
            data: {
              publicKey: newPublicKey(),
              label: old.label,
              branchId: old.branchId,
              allowedOrigins: old.allowedOrigins,
              consentAt: old.consentAt,
              consentBy: old.consentBy,
            } as never,
            select: SELECT,
          });
          return { old, row };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    service.forget(old.publicKey);
    journal(req, 'regenerate', row, old.publicKey);
    reply.code(201);
    return view(row);
  });

  app.delete('/api/widget-keys/:id', admin, async (req, reply) => {
    await requireOption(req);
    const { id } = req.params as { id: string };
    const scoped = tenantDb(req, db);
    const old = await scoped.widgetKey.findFirst({
      where: { id, revokedAt: null },
      select: SELECT,
    });
    if (!old) throw notFound();
    await scoped.widgetKey.updateMany({ where: { id }, data: { revokedAt: new Date(clock()) } });
    service.forget(old.publicKey);
    journal(req, 'revoke', old);
    return reply.code(204).send();
  });
}
