// /api/platform/apk (СА-6, ADR 0025): both roles read, only the owner publishes and changes.
// Upload is a raw binary body (application/octet-stream) with the metadata in the query: no
// multipart parser, so nothing is buffered and nothing is trusted from the client except the bytes.
import type { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { createGate } from '../../apk/gate.js';
import {
  createApkStore,
  APK_MAX_BYTES,
  APK_MAX_RELEASES,
  APK_QUOTA_BYTES,
} from '../../apk/store.js';
import {
  listReleases,
  publishRelease,
  revokeRelease,
  updateRelease,
  type Change,
} from '../../apk/service.js';
import { AppError, PublicAppError, parseWith, validate } from '../../http-errors.js';
import { reasonSchema } from '../audit.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { PlatformModule } from '../modules.js';

/** The metadata of an upload: a JSON object, base64url encoded, in the `X-Apk-Meta` header. */
export const uploadMeta = z
  .object({
    versionName: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,31}$/),
    versionCode: z.number().int().min(1).max(2_100_000_000),
    mandatory: z.boolean().default(false),
    rolloutPercent: z.number().int().min(0).max(100).default(100),
    notes: z
      .string()
      .trim()
      .max(500)
      .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(/[\r\n\t]/g, '')), UNSAFE_TEXT_ERROR)
      .default(''),
    reason: reasonSchema,
  })
  .strict();

const META_HEADER_MAX = 4096;

/** Why a header and not the query: addresses end up in proxy and access logs, headers do not. */
export function readUploadMeta(header: string | string[] | undefined) {
  if (typeof header !== 'string' || header.length === 0 || header.length > META_HEADER_MAX) {
    throw new AppError(400, 'validation_error', 'Некоректні дані запиту', [
      { in: 'header', path: 'x-apk-meta', message: 'missing or too long' },
    ]);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
  } catch {
    throw new AppError(400, 'validation_error', 'Некоректні дані запиту', [
      { in: 'header', path: 'x-apk-meta', message: 'not base64url JSON' },
    ]);
  }
  return parseWith(uploadMeta, raw, 'body');
}

const idParams = z.object({ id: z.string().min(1).max(40) });
const revokeBody = z.object({ reason: reasonSchema }).strict();
const patchBody = z
  .object({
    mandatory: z.boolean().optional(),
    rolloutPercent: z.number().int().min(0).max(100).optional(),
    reason: reasonSchema,
  })
  .strict()
  .refine((b) => b.mandatory !== undefined || b.rolloutPercent !== undefined, 'nothing to change');

export const apkModule: PlatformModule = async (scope, { config, db, clock, clientIp }) => {
  const store = config.apkStorageDir ? createApkStore(config.apkStorageDir) : null;
  // Leftovers of an upload killed by a restart.
  void store?.sweep().catch(() => undefined);
  // One upload at a time: the file is big and only one owner publishes.
  const uploads = createGate(1);
  const quotaError = () =>
    new AppError(409, 'apk_quota', 'Досягнуто ліміт сховища APK: приберіть непотрібні релізи');
  const read = { onRequest: platformGuard('owner', 'manager') };
  const write = { onRequest: [platformGuard('owner'), requireStepUp], bodyLimit: 16 * 1024 };
  const changeOf = (req: FastifyRequest): Change => ({
    actor: req.platform!.user,
    ip: clientIp(req),
  });

  scope.get('/apk/releases', read, async (req) => ({
    canEdit: req.platform!.user.role === 'owner',
    enabled: store !== null,
    items: await listReleases(db),
  }));

  scope.patch('/apk/releases/:id', write, async (req) => {
    const { id } = validate(req).params(idParams);
    const body = validate(req).body(patchBody);
    return updateRelease(db, changeOf(req), id, body);
  });

  scope.post('/apk/releases/:id/revoke', write, async (req) => {
    const { id } = validate(req).params(idParams);
    const body = validate(req).body(revokeBody);
    return revokeRelease(db, changeOf(req), id, body.reason, new Date(clock()));
  });

  // The upload route lives in an own child scope: the octet-stream parser is not added to the rest.
  await scope.register(async (child) => {
    child.addContentTypeParser('application/octet-stream', (_req, payload, done) =>
      done(null, payload),
    );
    child.post(
      '/apk/releases',
      { onRequest: [platformGuard('owner'), requireStepUp], bodyLimit: APK_MAX_BYTES },
      async (req, reply) => {
        if (!store) {
          throw new PublicAppError(
            503,
            'apk_storage_off',
            'Сховище APK не налаштоване (APK_STORAGE_DIR)',
          );
        }
        const meta = readUploadMeta(req.headers['x-apk-meta']);
        const declared = Number(req.headers['content-length'] ?? 0);
        if (declared > APK_MAX_BYTES) throw new AppError(413, 'apk_too_large', 'Файл завеликий');
        const leave = uploads.enter();
        if (!leave) throw new AppError(429, 'apk_busy', 'Інше завантаження ще триває');
        try {
          // Inside the gate: no second upload can slip between this check and the insert.
          const used = await db.apkRelease.aggregate({ _count: true, _sum: { sizeBytes: true } });
          const usedBytes = used._sum.sizeBytes ?? 0;
          if (used._count >= APK_MAX_RELEASES || usedBytes + declared > APK_QUOTA_BYTES) {
            throw quotaError();
          }
          const file = await store.receive(req.body as Readable, APK_MAX_BYTES);
          if (usedBytes + file.sizeBytes > APK_QUOTA_BYTES) {
            await store.discard(file);
            throw quotaError();
          }
          const view = await publishRelease(
            db,
            store,
            changeOf(req),
            meta,
            file,
            new Date(clock()),
          );
          return reply.status(201).send(view);
        } finally {
          leave();
        }
      },
    );
  });
};
