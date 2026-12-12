// The routes the Android player app calls (ADR 0025). Both need the screen token (Bearer), like
// every other screen route: only a paired screen is offered an update, an anonymous caller learns
// nothing (not even that releases exist). Nothing here is cacheable by a CDN.
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { AppError, PublicAppError, validate } from '../http-errors.js';
import { createKnownTokens } from '../screens/known-tokens.js';
import { createRequireScreen } from '../screens/guards.js';
import { WindowLimiter } from '../screens/window-limiter.js';
import { createGate } from './gate.js';
import { findUpdateFor, inRollout } from './service.js';
import type { ApkFileStore } from './store.js';

const MINUTE = 60_000;

const updateQuery = z.object({ versionCode: z.coerce.number().int().min(0).max(2_100_000_000) });
const fileParams = z.object({ id: z.string().min(1).max(40) });

export interface AndroidRoutesDeps {
  db: PrismaClient;
  store: ApkFileStore | null;
  clock: () => number;
  clientIp: ClientIpResolver;
  limits?: {
    updatePerMin: number;
    downloadPerMin: number;
    ipPerMin: number;
    /** Downloads streaming at the same time in this process. */
    concurrentDownloads?: number;
    /** A download with no progress for this long is cut. */
    downloadIdleMs?: number;
    /** A download holds its slot at most this long, however slowly it flows. */
    downloadMaxMs?: number;
  };
}

export interface UpdateAnswer {
  available: boolean;
  versionName?: string;
  versionCode?: number;
  sha256?: string;
  sizeBytes?: number;
  mandatory?: boolean;
  url?: string;
}

const throttled = (sec: number) =>
  new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', { retryAfterSec: sec });

/** One `bytes=a-b` range: null = whole file, 'bad' = unsatisfiable. */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'bad' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'bad';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'bad';
  return { start, end };
}

export function registerAndroidRoutes(app: FastifyInstance, d: AndroidRoutesDeps): void {
  const l = d.limits ?? { updatePerMin: 12, downloadPerMin: 6, ipPerMin: 120 };
  const perIp = new WindowLimiter(l.ipPerMin, MINUTE, d.clock);
  const updates = new WindowLimiter(l.updatePerMin, MINUTE, d.clock);
  const downloads = new WindowLimiter(l.downloadPerMin, MINUTE, d.clock);
  const gate = createGate(l.concurrentDownloads ?? 4);
  const idleMs = l.downloadIdleMs ?? 60_000;
  const maxMs = l.downloadMaxMs ?? 15 * 60_000;
  const requireScreen = createRequireScreen(d.db, createKnownTokens());

  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    const v = perIp.hit(d.clientIp(req));
    if (!v.ok) throw throttled(v.retryAfterSec);
    await requireScreen(req);
  };

  app.get('/api/android/update', { onRequest: guard }, async (req, reply) => {
    const { versionCode } = validate(req).query(updateQuery);
    const v = updates.hit(req.screen!.id);
    if (!v.ok) throw throttled(v.retryAfterSec);
    const release = d.store
      ? await findUpdateFor(
          d.db,
          req.screen!.id,
          versionCode,
          async (r) => (await d.store!.size(r.fileKey)) === r.sizeBytes,
        )
      : null;
    reply.header('cache-control', 'no-store');
    if (!release) return { available: false } satisfies UpdateAnswer;
    return {
      available: true,
      versionName: release.versionName,
      versionCode: release.versionCode,
      sha256: release.sha256,
      sizeBytes: release.sizeBytes,
      mandatory: release.mandatory,
      url: `/api/android/apk/${release.id}`,
    } satisfies UpdateAnswer;
  });

  app.get('/api/android/apk/:id', { onRequest: guard }, async (req, reply) => {
    const { id } = validate(req).params(fileParams);
    const v = downloads.hit(req.screen!.id);
    if (!v.ok) throw throttled(v.retryAfterSec);
    const row = d.store ? await d.db.apkRelease.findUnique({ where: { id } }) : null;
    const notFound = new AppError(404, 'not_found', 'Не знайдено');
    // Same rules as the offer: a screen outside the rollout is not served the file either.
    if (!row || row.revokedAt || !d.store || !inRollout(req.screen!.id, row)) throw notFound;
    const size = await d.store.size(row.fileKey);
    if (size === null || size !== row.sizeBytes) {
      req.log.error({ releaseId: row.id }, 'apk file is missing or has a wrong size');
      throw notFound;
    }
    const range = parseRange(req.headers.range, size);
    if (range === 'bad') {
      return reply.status(416).header('content-range', `bytes */${size}`).send();
    }
    const safeName = `medtablo-${row.versionName.replace(/[^0-9A-Za-z._+-]/g, '_')}.apk`;
    reply
      .header('content-type', 'application/vnd.android.package-archive')
      .header('content-disposition', `attachment; filename="${safeName}"`)
      .header('accept-ranges', 'bytes')
      .header('x-content-type-options', 'nosniff')
      .header('etag', `"${row.sha256}"`)
      .header('cache-control', 'no-store');
    const leave = gate.enter();
    if (!leave) {
      reply.header('retry-after', '30');
      throw new PublicAppError(503, 'busy', 'Сервер зайнятий, спробуйте за хвилину');
    }
    // The slot is given back when the response ends for any reason (done, aborted, cut, deadline).
    // `leave` is idempotent, so every path below may call it.
    const socket = req.raw.socket;
    const deadline = setTimeout(() => socket?.destroy(), maxMs);
    const release = () => {
      clearTimeout(deadline);
      leave();
    };
    reply.raw.once('close', release);
    // The connection may have dropped while we waited for the database and the disk: 'close'
    // already fired and will not fire again.
    if (reply.raw.destroyed || socket?.destroyed) {
      release();
      throw notFound;
    }
    if (typeof socket?.setTimeout === 'function') socket.setTimeout(idleMs, () => socket.destroy());
    const stream = (): Readable => {
      const s = d.store!.open(row.fileKey, range ?? undefined);
      s.once('close', release);
      return s;
    };
    if (range) {
      reply
        .status(206)
        .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
        .header('content-length', range.end - range.start + 1);
      return reply.send(stream());
    }
    reply.header('content-length', size);
    return reply.send(stream());
  });
}
