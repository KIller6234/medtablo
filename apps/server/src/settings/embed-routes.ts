// ADR 0029: the block with a foreign page on the board. `admin` (and the owner as admin) only; the block
// lives in `Settings.langRotation.embed` (no schema change; the other writers of that column keep this
// key, and this writer keeps theirs). Every address passes `validateEmbed` of packages/shared, the same
// function the board runs again before it draws the frame.
import {
  embedUpdateSchema,
  PSL_RULES,
  toEmbed,
  validateEmbed,
  type EmbedErrorCode,
  type EmbedProbe,
  type EmbedSettings,
  type EmbedUpdate,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AuditWriter } from '../audit/index.js';
import { guard, tenantDb } from '../auth/index.js';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { withConflictRetry } from '../tx-errors.js';
import { createLimiter, type ImportRateLimit } from '../user-limiter.js';
import { asObject } from './as-object.js';
import { ensureSettings } from './ensure.js';
import {
  probeEmbed,
  type HeadersTransport,
  type ProbeGate,
  type ProbeResult,
} from './embed-probe.js';

const TX_TIMEOUT_MS = 8_000;

const MESSAGES: Record<EmbedErrorCode, string> = {
  empty: 'Вкажіть адресу сторінки',
  too_long: 'Адреса або список задовгі',
  invalid_url: 'Некоректна адреса',
  scheme: 'Дозволені лише адреси https://',
  port: 'Адреса не може містити порт',
  userinfo: 'Адреса не може містити логін або пароль',
  ip_literal: 'IP-адреси не дозволені, потрібна назва сайту',
  reserved_host: 'Локальні й службові назви не дозволені',
  own_host: 'Не можна показувати сторінки самого табло та його домену',
  not_in_allowlist: 'Домен адреси не входить до списку дозволених',
  public_suffix: 'Не можна дозволити весь публічний домен (на кшталт *.com.ua)',
  bad_entry: 'Некоректний запис списку: потрібен домен або *.домен',
  bad_size: 'Розмір поза допустимим діапазоном',
  bad_block: 'Некоректні налаштування блоку',
};

/** Host only: the journal never gets the path or the query (they may carry a secret). */
const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/\.$/, '') || null;
  } catch {
    return null;
  }
};

const stripProbe = (e: EmbedSettings): EmbedUpdate => ({
  enabled: e.enabled,
  url: e.url,
  placement: e.placement,
  sizePct: e.sizePct,
  allow: e.allow,
});
const sameBlock = (a: EmbedSettings, b: EmbedUpdate): boolean =>
  JSON.stringify(stripProbe(a)) === JSON.stringify(b);
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((e, i) => e === b[i]);

export interface EmbedRoutesOptions {
  /** Hostnames that must never be framed: our own (PUBLIC_URL, CABINET_ORIGIN, PLATFORM_ORIGINS, ...). */
  own: readonly string[];
  /** The host that frames the page (for `frame-ancestors`). */
  boardHost: string;
  audit: AuditWriter;
  clientIp: ClientIpResolver;
  transport: HeadersTransport;
  gate: ProbeGate;
  clock?: () => number;
  /** Writes and probes per user in a window (default 10 a minute). */
  rateLimit?: ImportRateLimit;
}

export async function registerEmbedSettingsRoutes(
  app: FastifyInstance,
  db: PrismaClient,
  o: EmbedRoutesOptions,
): Promise<void> {
  const clock = o.clock ?? Date.now;
  const byUser = createLimiter(o.rateLimit ?? { max: 10, windowMs: 60_000 });
  const own = [...o.own];

  const readStored = async (scoped: ReturnType<typeof tenantDb>): Promise<EmbedSettings> => {
    const row = await scoped.settings.findFirst({ select: { langRotation: true } });
    return toEmbed(asObject(row?.langRotation).embed);
  };

  /** One probe under the gate; never throws. `undefined` = not run (limit reached). */
  async function runProbe(
    organizationId: string,
    block: Pick<EmbedUpdate, 'url' | 'allow'>,
  ): Promise<EmbedProbe | { limited: 'rate' | 'busy' }> {
    const slot = o.gate.acquire(organizationId);
    if (!slot.ok) return { limited: slot.reason };
    let result: ProbeResult;
    try {
      result = await probeEmbed(
        { url: block.url, allow: block.allow, own, boardHost: o.boardHost },
        { transport: o.transport },
      );
    } catch {
      result = { state: 'unreachable', reason: 'network' };
    } finally {
      slot.release();
    }
    return {
      state: result.state,
      at: new Date(clock()).toISOString(),
      ...(result.reason ? { reason: result.reason.slice(0, 120) } : {}),
    };
  }

  /** Writes `embed` (read, compare and write in one SERIALIZABLE transaction; other keys are kept). */
  const writeBlock = (
    req: FastifyRequest,
    next: (prev: EmbedSettings) => EmbedSettings | null,
  ): Promise<{ prev: EmbedSettings; written: EmbedSettings | null }> =>
    withConflictRetry(() =>
      tenantDb(req, db).$transaction(
        async (tx) => {
          const row = await tx.settings.findFirst({ select: { langRotation: true } });
          const prev = toEmbed(asObject(row?.langRotation).embed);
          const value = next(prev);
          if (value === null) return { prev, written: null };
          await ensureSettings(tx);
          const fresh = await tx.settings.findFirst({ select: { langRotation: true } });
          const { count } = await tx.settings.updateMany({
            where: {},
            data: { langRotation: { ...asObject(fresh?.langRotation), embed: { ...value } } },
          });
          if (count !== 1)
            throw new AppError(409, 'write_conflict', 'Дані змінилися одночасно, повторіть дію');
          return { prev, written: value };
        },
        { isolationLevel: 'Serializable', timeout: TX_TIMEOUT_MS },
      ),
    );

  app.get('/api/settings/embed', { onRequest: guard() }, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return readStored(tenantDb(req, db));
  });

  const write = { onRequest: [guard('admin'), async (req: FastifyRequest) => byUser(req)] };

  app.put('/api/settings/embed', write, async (req, reply) => {
    const body = validate(req).body(embedUpdateSchema);
    const checked = validateEmbed(body, own, PSL_RULES);
    if (!checked.ok) {
      const code = checked.issues[0]?.code ?? 'bad_block';
      throw new AppError(400, 'invalid_embed', MESSAGES[code], checked.issues);
    }
    const next = checked.value;
    const organizationId = req.auth!.user.organizationId;
    const current = await readStored(tenantDb(req, db));
    reply.header('cache-control', 'no-store');
    if (sameBlock(current, next)) {
      req.audit = { skip: true };
      return current;
    }
    // The probe belongs to an address and a list: layout changes keep the old result, anything else
    // asks again (outside the transaction: it may take seconds). A reached limit only skips the check.
    const sameTarget =
      current.enabled === next.enabled &&
      current.url === next.url &&
      sameList(current.allow, next.allow);
    let probe: EmbedProbe | undefined;
    let limited: string | undefined;
    if (next.enabled && next.url !== '') {
      if (sameTarget && current.probe) probe = current.probe;
      else {
        const r = await runProbe(organizationId, next);
        if ('limited' in r) limited = r.limited;
        else probe = r;
      }
    }
    const { prev } = await writeBlock(req, () => ({ ...next, ...(probe ? { probe } : {}) }));

    const changed: string[] = [];
    if (prev.enabled !== next.enabled) changed.push('enabled');
    if (prev.url !== next.url) changed.push('url');
    if (prev.placement !== next.placement) changed.push('placement');
    if (prev.sizePct !== next.sizePct) changed.push('sizePct');
    const added = next.allow.filter((e) => !prev.allow.includes(e));
    const removed = prev.allow.filter((e) => !next.allow.includes(e));
    if (added.length > 0 || removed.length > 0) changed.push('allow');
    const host = hostOf(next.url) ?? hostOf(prev.url);
    req.audit = {
      entity: 'embed',
      action: 'embed.update',
      details: {
        changed,
        ...(host ? { host } : {}),
        ...(probe ? { probe: probe.state } : {}),
        ...(limited ? { probeSkipped: limited } : {}),
      },
    };
    const user = req.auth!.user;
    // The change is saved already: a journal row that fails must never turn into a 500 (the writer
    // logs its own failure), so every row is attempted and none is awaited as a precondition.
    const rows = [
      ...added.map((entry) => ({ action: 'embed.allow.add', entry })),
      ...removed.map((entry) => ({ action: 'embed.allow.remove', entry })),
    ];
    await Promise.allSettled(
      rows.map((r) =>
        o.audit.write({
          organizationId,
          userId: user.id,
          actor: user.login,
          ip: o.clientIp(req),
          action: r.action,
          entity: 'embed',
          details: { entry: r.entry },
        }),
      ),
    );
    return toEmbed({ ...next, ...(probe ? { probe } : {}) });
  });

  app.post('/api/settings/embed/probe', write, async (req, reply) => {
    const organizationId = req.auth!.user.organizationId;
    const current = await readStored(tenantDb(req, db));
    if (current.url === '')
      throw new AppError(400, 'nothing_to_probe', 'Спершу збережіть адресу сторінки');
    const r = await runProbe(organizationId, current);
    if ('limited' in r)
      throw new AppError(
        429,
        'too_many_requests',
        r.limited === 'rate'
          ? 'Забагато перевірок, спробуйте за хвилину'
          : 'Інша перевірка ще триває, спробуйте за кілька секунд',
      );
    // The result belongs to the address that was checked: when it changed meanwhile, nothing is written.
    const { written, prev } = await writeBlock(req, (now) =>
      now.url === current.url && sameList(now.allow, current.allow) ? { ...now, probe: r } : null,
    );
    const host = hostOf(current.url);
    req.audit = {
      entity: 'embed',
      action: 'embed.probe',
      details: {
        state: r.state,
        ...(host ? { host } : {}),
        ...(written ? {} : { discarded: true }),
      },
    };
    reply.header('cache-control', 'no-store');
    return written ?? prev;
  });
}
