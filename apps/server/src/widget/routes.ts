// Public routes of the website widget (ADR 0040): no cookie, no session, no CORS. An unknown, revoked
// or malformed key answers the same 404 (no oracle) with `frame-ancestors 'none'`.
import { widgetQuerySchema } from '@medtablo/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import { allowFraming } from '../security-headers.js';
import { WindowLimiter, type Verdict } from '../screens/window-limiter.js';
import { widgetPageCsp } from './headers.js';
import { LruTtl, type WidgetService } from './service.js';
import type { PublicKeyRow } from './unscoped.js';

const MINUTE = 60_000;
export const WIDGET_RATE = { address: 60, key: 300, unknown: 30 } as const;

export interface PublicWidgetDeps {
  service: WidgetService;
  /** The built page; null = the release has no widget build. */
  shell: string | null;
  clock: () => number;
  /** Bucket of the client address. */
  clientIp: (req: FastifyRequest) => string;
}

const unavailable = () => new AppError(404, 'widget_unavailable', 'Віджет недоступний');

export function registerPublicWidget(app: FastifyInstance, deps: PublicWidgetDeps): void {
  const { service, clock } = deps;
  const byAddress = new WindowLimiter(WIDGET_RATE.address, MINUTE, clock);
  const byKey = new WindowLimiter(WIDGET_RATE.key, MINUTE, clock);
  const unknown = new WindowLimiter(WIDGET_RATE.unknown, MINUTE, clock);
  /** Unknown keys already counted: the cap is on DIFFERENT ones. */
  const counted = new LruTtl<true>(10_000, MINUTE, clock);

  function enforce(reply: FastifyReply, verdict: Verdict): void {
    if (verdict.ok) return;
    reply.header('retry-after', String(verdict.retryAfterSec));
    throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
  }

  async function resolve(req: FastifyRequest, reply: FastifyReply): Promise<PublicKeyRow | null> {
    const ip = deps.clientIp(req);
    enforce(reply, unknown.peek(ip));
    enforce(reply, byAddress.hit(ip));
    const { key } = req.params as { key: string };
    const row = await service.lookup(key);
    if (!row) {
      const seen = `${ip} ${key.slice(0, 64)}`;
      if (!counted.get(seen)) {
        counted.set(seen, true);
        unknown.record(ip);
      }
      return null;
    }
    return row;
  }

  const options = { exposeHeadRoute: true };

  app.get('/widget/:key', options, async (req, reply) => {
    const row = await resolve(req, reply);
    reply.header('cache-control', 'no-cache').header('referrer-policy', 'no-referrer');
    if (!row) return reply.code(404).type('text/plain; charset=utf-8').send('Віджет недоступний');
    if (deps.shell === null) {
      req.log.error('widget: widget.html is missing from this build');
      return reply.code(503).type('text/plain; charset=utf-8').send('Віджет недоступний');
    }
    // The clinic's sites stay allowed while the access is off: its visitors read the text.
    allowFraming(reply, widgetPageCsp(row.allowedOrigins));
    return reply.type('text/html; charset=utf-8').send(deps.shell);
  });

  app.get('/api/widget/:key/schedule', options, async (req, reply) => {
    const row = await resolve(req, reply);
    const allowed = row ? await service.access(row) : null;
    if (!row || !allowed) throw unavailable();
    const body = await service.data(row, widgetQuerySchema.parse(req.query), allowed, () =>
      enforce(reply, byKey.hit(row.publicKey)),
    );
    void service.touch(row).catch((err: unknown) => {
      req.log.warn({ err: (err as Error).name }, 'widget: lastSeenAt not written');
    });
    reply.header('cache-control', 'public, max-age=60');
    return body;
  });
}
