// The cabinet side of the API key (ADR 0043): admin only, option `api`, the whole key is shown ONCE
// (create, rotate); the database keeps its SHA-256 and a short prefix. The journal never has a key.
import { randomBytes } from 'node:crypto';
import {
  API_KEY_LIMITS,
  API_KEY_PREFIX_LEN,
  apiKeyCreateSchema,
  type ApiKeyIssued,
  type ApiKeySettings,
  type ApiKeyView,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { optionDisabled } from '../access-mode-options.js';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { CLIENT_PRODUCT, type Entitlements } from '../platform/entitlements/index.js';
import { withConflictRetry } from '../tx-errors.js';
import { sha256 } from './service.js';

export const newApiKey = (): string => `mtk_${randomBytes(32).toString('base64url')}`;

export interface ApiKeysDeps {
  db: PrismaClient;
  entitlements: Entitlements;
  clock: () => number;
  /** `PUBLIC_URL`: the origin written into the examples. */
  publicUrl: string | undefined;
}

const SELECT = { id: true, prefix: true, label: true, createdAt: true, lastUsedAt: true } as const;
type Row = {
  id: string;
  prefix: string;
  label: string;
  createdAt: Date;
  lastUsedAt: Date | null;
};
const view = (r: Row): ApiKeyView => ({
  id: r.id,
  prefix: r.prefix,
  label: r.label,
  createdAt: r.createdAt.toISOString(),
  lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
});
const notFound = () => new AppError(404, 'not_found', 'Ключ не знайдено');

export function registerApiKeyRoutes(app: FastifyInstance, deps: ApiKeysDeps): void {
  const { db, entitlements, clock } = deps;
  const admin = { onRequest: guard('admin') };

  /** The hook lets an organization without any access record through (ADR 0017); the API does not. */
  async function requireOption(req: FastifyRequest): Promise<void> {
    const enabled = await entitlements.options(req.auth!.user.organizationId, CLIENT_PRODUCT);
    if (!enabled?.includes('api')) throw optionDisabled('api');
  }

  const journal = (req: FastifyRequest, verb: string, row: Row, oldPrefix?: string) => {
    req.audit = {
      entity: 'api-key',
      action: `apikey.${verb}`,
      entityId: row.id,
      // The prefix only (8 characters of 47), never the key or its hash.
      details: { prefix: row.prefix, ...(oldPrefix ? { oldPrefix } : {}), label: row.label },
    };
  };

  const issue = (row: Row, key: string): ApiKeyIssued => ({ ...view(row), key });

  app.get('/api/api-keys', admin, async (req, reply): Promise<ApiKeySettings> => {
    await requireOption(req);
    const keys = await tenantDb(req, db).apiKey.findMany({
      where: { revokedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: SELECT,
    });
    reply.header('cache-control', 'no-store');
    return { origin: deps.publicUrl ?? null, keys: keys.map(view) };
  });

  app.post('/api/api-keys', admin, async (req, reply) => {
    await requireOption(req);
    const body = validate(req).body(apiKeyCreateSchema);
    const scoped = tenantDb(req, db);
    const key = newApiKey();
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          if ((await tx.apiKey.count({ where: { revokedAt: null } })) >= API_KEY_LIMITS.keys) {
            throw new AppError(
              409,
              'limit_reached',
              `Не більше ${API_KEY_LIMITS.keys} активних ключів: відкличте непотрібний`,
            );
          }
          return tx.apiKey.create({
            // organizationId is added by the tenant client.
            data: {
              prefix: key.slice(0, API_KEY_PREFIX_LEN),
              keyHash: sha256(key),
              label: body.label,
              createdBy: req.auth!.user.id,
            } as never,
            select: SELECT,
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    journal(req, 'create', row);
    reply.code(201).header('cache-control', 'no-store');
    return issue(row, key);
  });

  /** Rotation: a new key with the label of the old one; the old one stops working at once. */
  app.post('/api/api-keys/:id/regenerate', admin, async (req, reply) => {
    await requireOption(req);
    const { id } = req.params as { id: string };
    const scoped = tenantDb(req, db);
    const key = newApiKey();
    const { old, row } = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const old = await tx.apiKey.findFirst({ where: { id, revokedAt: null } });
          if (!old) throw notFound();
          await tx.apiKey.updateMany({ where: { id }, data: { revokedAt: new Date(clock()) } });
          const row = await tx.apiKey.create({
            data: {
              prefix: key.slice(0, API_KEY_PREFIX_LEN),
              keyHash: sha256(key),
              label: old.label,
              createdBy: req.auth!.user.id,
            } as never,
            select: SELECT,
          });
          return { old, row };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    journal(req, 'regenerate', row, old.prefix);
    reply.code(201).header('cache-control', 'no-store');
    return issue(row, key);
  });

  app.delete('/api/api-keys/:id', admin, async (req, reply) => {
    await requireOption(req);
    const { id } = req.params as { id: string };
    const scoped = tenantDb(req, db);
    const old = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const row = await tx.apiKey.findFirst({ where: { id, revokedAt: null }, select: SELECT });
          if (!row) throw notFound();
          await tx.apiKey.updateMany({ where: { id }, data: { revokedAt: new Date(clock()) } });
          return row;
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    journal(req, 'revoke', old);
    return reply.code(204).send();
  });
}
