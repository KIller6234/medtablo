import {
  languageCodeParamSchema,
  languageCreateSchema,
  languageUpdateSchema,
  localeImportRequestSchema,
  stringsPatchSchema,
  translationsPatchSchema,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { makeNotifier, type ChangeNotifier } from '../change-notifier.js';
import { AppError, validate } from '../http-errors.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import { withConflictRetry } from '../tx-errors.js';
import {
  commitImport,
  createLanguage,
  deleteLanguage,
  exportLanguage,
  getStrings,
  getTranslations,
  listLanguages,
  patchStrings,
  previewImport,
  patchTranslations,
  updateLanguage,
} from './service.js';

/**
 * Explicit body limits (not the global 1 MiB). Worst cases, in UTF-8 bytes, with the schema limits:
 * - translations: 2000 doctor rows x (id 64 + spec 120 + name 160 + note 200 characters, up to 3 bytes
 *   each = 1 464, + about 45 of JSON keys and quotes) = about 3.0 MB; 100 floors x 1.6 KB and the
 *   organization are negligible. 4 MiB leaves a margin.
 * - strings: 200 keys x (64 + 1000 characters x 3 bytes) = about 0.62 MB; 1 MiB.
 * - language create/update: two short fields; 16 KiB.
 */
export const TRANSLATIONS_BODY_LIMIT = 4 * 1024 * 1024;
export const STRINGS_BODY_LIMIT = 1024 * 1024;
const SMALL_BODY = 16 * 1024;
/**
 * Import: at most 12 files, 256 KiB of text in total (the shared parser enforces it again). JSON
 * escaping can double the size (every `"` becomes `\"`), so 256 KiB x 2 = 512 KiB, plus 64 KiB for
 * the paths, the keys of the object and the other fields.
 */
export const IMPORT_BODY_LIMIT = 576 * 1024;

const codeParam = z.object({ code: languageCodeParamSchema });

export interface LanguageRoutesOptions {
  /**
   * Seam for realtime (5.1): called after every committed write with the organization id. A no-op
   * until the WebSocket hub exists; injected like `onEvent` of auth.
   */
  notifyChanged?: ChangeNotifier;
  /** Commits per user (10/min, like the Excel import). */
  importRateLimit?: ImportRateLimit;
  /** Previews per user (30/min: a preview is repeated when the mode or the file changes). */
  previewRateLimit?: ImportRateLimit;
}

/**
 * Languages of the organization (ADR 0011): CRUD and interface strings are settings (admin only),
 * translations of doctors and floors are schedule data (admin + editor), viewer reads.
 */
export async function registerLanguageRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  options: LanguageRoutesOptions = {},
): Promise<void> {
  const notify = makeNotifier(options.notifyChanged, app.log, 'languages');
  const orgOf = (req: Parameters<typeof tenantDb>[0]) => req.auth!.user.organizationId;
  // Authentication and roles run in `onRequest`: before the body is read and parsed, so an anonymous
  // client cannot make the server buffer up to 4 MiB before the 401/403.
  const admin = { onRequest: guard('admin') };
  // The limiters run in `onRequest` right after the guard (only `req.auth` is needed), so a refused
  // request never makes the server buffer the 576 KiB body. A preview is repeated while the user
  // switches the mode, so it has its own, larger window; commits keep the Excel import's 10/min.
  const limitCommit = createLimiter(options.importRateLimit ?? { max: 10, windowMs: 60_000 });
  const limitPreview = createLimiter(options.previewRateLimit ?? { max: 30, windowMs: 60_000 });
  const importRoute = (limit: (req: Parameters<typeof limitCommit>[0]) => void) => ({
    onRequest: [guard('admin'), async (req: Parameters<typeof limitCommit>[0]) => limit(req)],
    bodyLimit: IMPORT_BODY_LIMIT,
  });
  const noStore = (reply: { header(k: string, v: string): unknown }) =>
    reply.header('cache-control', 'no-store');

  app.get('/api/languages', { onRequest: guard() }, async (req, reply) => {
    noStore(reply);
    return { items: await listLanguages(tenantDb(req, db)) };
  });

  app.post('/api/languages', { ...admin, bodyLimit: SMALL_BODY }, async (req, reply) => {
    const body = validate(req).body(languageCreateSchema);
    const scoped = tenantDb(req, db);
    const item = await createLanguage(scoped, body);
    req.audit = { entity: 'language', entityId: body.code, details: { code: body.code } };
    notify(orgOf(req));
    noStore(reply);
    return reply.status(201).send(item);
  });

  app.patch('/api/languages/:code', { ...admin, bodyLimit: SMALL_BODY }, async (req, reply) => {
    const { code } = validate(req).params(codeParam);
    const body = validate(req).body(languageUpdateSchema);
    const scoped = tenantDb(req, db);
    const { changed, item } = await updateLanguage(scoped, code, body);
    if (changed) {
      req.audit = {
        entity: 'language',
        entityId: code,
        details: {
          fields: Object.keys(body).sort(),
          ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        },
      };
      notify(orgOf(req));
    } else {
      req.audit = { skip: true };
    }
    noStore(reply);
    return item;
  });

  app.delete('/api/languages/:code', admin, async (req, reply) => {
    const { code } = validate(req).params(codeParam);
    const report = await withConflictRetry(() =>
      deleteLanguage(tenantDb(req, db), orgOf(req), code),
    );
    req.audit = { entity: 'language', entityId: code, details: { ...report } };
    notify(orgOf(req));
    return reply.status(204).send();
  });

  app.get('/api/languages/:code/export', { onRequest: guard() }, async (req, reply) => {
    const { code } = validate(req).params(codeParam);
    noStore(reply);
    return exportLanguage(tenantDb(req, db), code);
  });

  app.post('/api/languages/import/preview', importRoute(limitPreview), async (req, reply) => {
    const body = validate(req).body(localeImportRequestSchema);
    req.audit = { skip: true };
    noStore(reply);
    return previewImport(tenantDb(req, db), body);
  });

  app.post('/api/languages/import/commit', importRoute(limitCommit), async (req, reply) => {
    const body = validate(req).body(localeImportRequestSchema);
    const result = await withConflictRetry(() => commitImport(tenantDb(req, db), body));
    if (result.created || result.added + result.changed + result.cleared > 0) {
      req.audit = {
        entity: 'language-import',
        entityId: result.code,
        details: {
          mode: body.mode,
          created: result.created,
          added: result.added,
          changed: result.changed,
          cleared: result.cleared,
        },
      };
      notify(orgOf(req));
    } else {
      req.audit = { skip: true };
    }
    noStore(reply);
    return result;
  });

  app.get('/api/languages/:code/strings', { onRequest: guard() }, async (req, reply) => {
    const { code } = validate(req).params(codeParam);
    noStore(reply);
    return getStrings(tenantDb(req, db), code);
  });

  app.patch(
    '/api/languages/:code/strings',
    { ...admin, bodyLimit: STRINGS_BODY_LIMIT },
    async (req, reply) => {
      const { code } = validate(req).params(codeParam);
      const body = validate(req).body(stringsPatchSchema);
      const result = await patchStrings(tenantDb(req, db), code, body.strings);
      if (result.changed > 0) {
        req.audit = {
          entity: 'language-strings',
          entityId: code,
          details: { keys: result.changed },
        };
        notify(orgOf(req));
      } else {
        req.audit = { skip: true };
      }
      noStore(reply);
      return result;
    },
  );

  app.get('/api/languages/:code/translations', { onRequest: guard() }, async (req, reply) => {
    const { code } = validate(req).params(codeParam);
    noStore(reply);
    return getTranslations(tenantDb(req, db), code);
  });

  app.patch(
    '/api/languages/:code/translations',
    { onRequest: guard('admin', 'editor'), bodyLimit: TRANSLATIONS_BODY_LIMIT },
    async (req, reply) => {
      const { code } = validate(req).params(codeParam);
      const body = validate(req).body(translationsPatchSchema);
      // The organization name is a setting: an editor sending it is refused before anything is saved.
      if (body.organization !== undefined && req.auth!.user.role !== 'admin') {
        throw new AppError(403, 'forbidden', 'Недостатньо прав');
      }
      const result = await patchTranslations(tenantDb(req, db), code, body);
      if (result.changed > 0) {
        req.audit = {
          entity: 'language-translations',
          entityId: code,
          details: {
            doctors: result.doctors,
            floors: result.floors,
            organization: result.organization,
          },
        };
        notify(orgOf(req));
      } else {
        req.audit = { skip: true };
      }
      noStore(reply);
      return result;
    },
  );
}
