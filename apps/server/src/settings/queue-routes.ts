import {
  queueSettingsWriteSchema,
  toQueueSettings,
  type QueueCheckView,
  type QueueSettings,
  type QueueSettingsView,
  type QueueStatusView,
  isAdminRole,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { checkTarget } from '../queue/ssrf.js';
import { ensureSettings } from './ensure.js';

const URL_MESSAGES = {
  bad_url: 'Некоректна адреса: потрібен http(s) без логіна й пароля в адресі',
  scheme: 'Потрібна захищена адреса (https://)',
  host_not_allowed: 'Ця адреса не дозволена: внутрішні й службові адреси недоступні',
  port: 'Цей порт не дозволений (за замовчуванням лише 443)',
} as const;

const CHECK_MIN_GAP_MS = 3_000;
const CHECK_PER_MINUTE = 20;

const storedKey = (queue: unknown): string | null => {
  const k = (queue as { keyEnc?: unknown } | null)?.keyEnc;
  return typeof k === 'string' && k !== '' ? k : null;
};
const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};
/** Only an admin sees the whole address: its path and query may carry an identifier or a token. */
const shownUrl = (url: string, isAdmin: boolean): string => {
  if (isAdmin || url === '') return url;
  return originOf(url);
};
const view = (s: QueueSettings, keySet: boolean, isAdmin: boolean): QueueSettingsView => ({
  ...s,
  url: shownUrl(s.url, isAdmin),
  keySet,
});

/**
 * Queue integration settings (task 7.1): any role reads (the query of the address is for admins
 * only), only admin writes. Stored in `Settings.queue`; the API key is stored encrypted, never
 * returned and never journaled. After the commit the poller re-reads the organization.
 */
export async function registerQueueSettingsRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  clock: () => number = Date.now,
): Promise<void> {
  app.get('/api/settings/queue', { onRequest: guard() }, async (req, reply) => {
    const row = await tenantDb(req, db).settings.findFirst({ select: { queue: true } });
    reply.header('cache-control', 'no-store');
    return view(
      toQueueSettings(row?.queue),
      storedKey(row?.queue) !== null,
      isAdminRole(req.auth!.user.role),
    );
  });

  app.put('/api/settings/queue', { onRequest: guard('admin') }, async (req, reply) => {
    const body = validate(req).body(queueSettingsWriteSchema);
    const { apiKey, clearKey, ...next } = body;
    if (next.url !== '') {
      const t = checkTarget(next.url, app.queuePolicy);
      if (!t.ok) throw new AppError(400, 'queue_url_not_allowed', URL_MESSAGES[t.reason]);
    }
    if (apiKey !== undefined && !app.queueVault.available) {
      throw new AppError(
        409,
        'queue_key_unavailable',
        'Зберігання ключів не налаштоване на сервері (QUEUE_KEY_SECRET). Зверніться до адміністратора системи',
      );
    }
    const orgId = req.auth!.user.organizationId;
    const scoped = tenantDb(req, db);
    const { prev, prevHadKey, keyEnc } = await scoped.$transaction(async (tx) => {
      const row = await tx.settings.findFirst({ select: { queue: true } });
      const prev = toQueueSettings(row?.queue);
      const prevKey = storedKey(row?.queue);
      // A key belongs to the server it was given for: another origin without a new key = no key
      // (otherwise changing the address would send the stored key to the new host).
      const moved = originOf(next.url) !== originOf(prev.url);
      let keyEnc: string | null = prevKey;
      if (apiKey !== undefined) keyEnc = app.queueVault.encrypt(orgId, apiKey);
      else if (clearKey || moved) keyEnc = null;
      else if (keyEnc && !app.queueVault.isCurrent(keyEnc)) {
        // Made with the previous secret (rotation): re-encrypt with the current one, or drop it
        // when it cannot be opened any more (the admin sees "key not set" and enters it again).
        const plain = app.queueVault.decrypt(orgId, keyEnc);
        keyEnc = plain === null ? null : app.queueVault.encrypt(orgId, plain);
      }
      await ensureSettings(tx);
      const { count } = await tx.settings.updateMany({
        where: {},
        data: { queue: { ...next, ...(keyEnc ? { keyEnc } : {}) } },
      });
      if (count !== 1)
        throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
      return { prev, prevHadKey: prevKey !== null, keyEnc };
    });
    try {
      await app.queue.reload(orgId);
    } catch (err) {
      req.log.warn({ err: (err as Error).name }, 'queue: reload after a settings save failed');
    }

    const details: Record<string, unknown> = {};
    for (const f of [
      'enabled',
      'intervalSec',
      'listField',
      'ticketField',
      'cabinetField',
    ] as const) {
      if (prev[f] !== next[f]) details[f] = { from: prev[f], to: next[f] };
    }
    // The address is journaled as an origin only: the path and query may carry identifiers.
    if (prev.url !== next.url) details.url = { from: originOf(prev.url), to: originOf(next.url) };
    if (apiKey !== undefined) details.keyChange = 'set';
    else if (prevHadKey && keyEnc === null) details.keyChange = 'cleared';
    if (Object.keys(details).length > 0) req.audit = { entity: 'queue-settings', details };
    else req.audit = { skip: true };
    reply.header('cache-control', 'no-store');
    return view(next, keyEnc !== null, true);
  });

  app.get('/api/settings/queue/status', { onRequest: guard() }, async (req, reply) => {
    const out: QueueStatusView = app.queue.statusFor(req.auth!.user.organizationId);
    reply.header('cache-control', 'no-store');
    return out;
  });

  // «Перевірити зараз»: one request with the SAVED settings (never a draft: a draft could point the
  // stored key at another host). Limited per organization; does not touch the live state.
  const recent = new Map<string, number[]>();
  app.post('/api/settings/queue/check', { onRequest: guard('admin') }, async (req, reply) => {
    const orgId = req.auth!.user.organizationId;
    const t = clock();
    const list = (recent.get(orgId) ?? []).filter((x) => t - x < 60_000);
    const last = list[list.length - 1];
    const wait =
      last !== undefined && t - last < CHECK_MIN_GAP_MS
        ? CHECK_MIN_GAP_MS - (t - last)
        : list.length >= CHECK_PER_MINUTE
          ? 60_000 - (t - list[0]!)
          : 0;
    if (wait > 0) {
      const sec = Math.max(1, Math.ceil(wait / 1000));
      reply.header('retry-after', String(sec));
      throw new AppError(429, 'queue_check_rate_limit', `Перевірку можна повторити через ${sec} с`);
    }
    recent.set(orgId, [...list, t]);
    // Forget organizations that have not checked for a minute (the map must not grow forever).
    for (const [id, times] of recent) {
      if (times.every((x) => t - x >= 60_000)) recent.delete(id);
    }
    req.audit = { skip: true };
    const out: QueueCheckView = await app.queue.check(orgId);
    reply.header('cache-control', 'no-store');
    return out;
  });
}
