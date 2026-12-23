import {
  SCREEN_LIMITS,
  heartbeatSchema,
  pairRequestSchema,
  type PairRequestResponse,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PrismaClient } from '../db.js';
import type { ClientIpResolver } from '../client-ip.js';
import { AppError, validate } from '../http-errors.js';
import {
  bearerToken,
  hashScreenToken,
  invalidScreenToken,
  type createRequireScreen,
} from './guards.js';
import { MINUTE_MS, type ScreenLimits } from './limits.js';
import type { KnownTokens } from './known-tokens.js';
import type { Liveness } from './liveness.js';
import type { PairService } from './pair-service.js';
import type { QueueReader } from '../queue/service.js';
import { buildPlayerStateBody, stateScopeKey, type AlertReader } from './player-state.js';
import { etagMatches, spliceState, type StateCache } from './state-cache.js';
import type { Receipt, UnknownThrottle } from './unknown-throttle.js';
import { WindowLimiter } from './window-limiter.js';

/** Public bodies and heartbeats are tiny; anything bigger is refused before it is parsed. */
const BODY_LIMIT = 1024;

export interface PlayerRouteDeps {
  db: PrismaClient;
  service: PairService;
  liveness: Liveness;
  known: KnownTokens;
  requireScreen: ReturnType<typeof createRequireScreen>;
  limits: ScreenLimits;
  clock: () => number;
  clientIp: ClientIpResolver;
  stateCache: StateCache;
  alerts: AlertReader;
  queue: QueueReader;
  /** Hostnames the embed block may never frame (ADR 0029). */
  embedOwn?: readonly string[];
  /** The unknown-token budget (shared with the WebSocket auth). */
  unknown: UnknownThrottle;
}

const throttled = (retryAfterSec: number) =>
  new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', { retryAfterSec });

/** Player side (ADR 0005): the public pairing request and Bearer-token routes. */
export function registerPlayerRoutes(app: FastifyInstance, d: PlayerRouteDeps): void {
  const { limits: l, clock } = d;
  const perIp = new WindowLimiter(l.ipPerMin, MINUTE_MS, clock);
  const global = new WindowLimiter(l.globalPerMin, MINUTE_MS, clock);
  const statusByToken = new WindowLimiter(l.statusPerMin, MINUTE_MS, clock);
  const unknownByIp = new WindowLimiter(l.statusUnknownPerMin, MINUTE_MS, clock);
  const stateByToken = new WindowLimiter(l.statePerMin, MINUTE_MS, clock);
  const beatByToken = new WindowLimiter(l.heartbeatPerMin, MINUTE_MS, clock);

  // onRequest: runs before the body is read, so anonymous callers cannot make us parse anything.
  app.post(
    '/api/player/pair/request',
    {
      bodyLimit: BODY_LIMIT,
      onRequest: async (req: FastifyRequest) => {
        const ip = d.clientIp(req);
        const v = perIp.hit(ip);
        const g = v.ok ? global.hit('all') : v;
        if (!g.ok) {
          req.log.warn({ ipKey: ip }, 'pair request throttled');
          throw throttled(g.retryAfterSec);
        }
      },
    },
    async (req, reply) => {
      const hints = validate(req).body(pairRequestSchema);
      const r = d.service.requestPair(hints, d.clientIp(req));
      const body: PairRequestResponse = {
        code: r.code,
        token: r.token,
        expiresAt: r.expiresAt.toISOString(),
        pollSec: SCREEN_LIMITS.pairPollSec,
      };
      return reply.status(201).send(body);
    },
  );

  app.get('/api/player/pair/status', async (req) => {
    const ip = d.clientIp(req);
    const token = bearerToken(req);
    const hash = token ? hashScreenToken(token) : null;
    // A token this process knows (pending or paired) never counts as garbage and is never blocked
    // by garbage from the same address (a NAT shared with 20 other screens).
    const knownToken = hash !== null && d.service.knows(hash);
    if (!knownToken) {
      const garbage = unknownByIp.peek(ip);
      if (!garbage.ok) throw throttled(garbage.retryAfterSec);
    }
    if (!token || hash === null) {
      unknownByIp.record(ip);
      throw invalidScreenToken();
    }
    const v = statusByToken.hit(hash);
    if (!v.ok) throw throttled(v.retryAfterSec);
    const status = await d.service.status(token);
    if (status.status === 'unknown' && !knownToken) unknownByIp.record(ip);
    return status;
  });

  /**
   * Bearer-token routes (same rules as the WebSocket auth): a token this process has not seen
   * succeed is CHARGED to the unknown-token budget before the database is asked (a concurrent burst
   * cannot all slip under the limit) and refunded when the screen exists or the lookup failed for
   * a reason that is not the token's (database error).
   */
  const charges = new WeakMap<FastifyRequest, { ip: string; receipt: Receipt }>();
  const tokenHooks = (perToken: WindowLimiter, { body }: { body: boolean }) => ({
    ...(body ? { bodyLimit: BODY_LIMIT } : {}),
    onRequest: async (req: FastifyRequest) => {
      const token = bearerToken(req);
      const ip = d.clientIp(req);
      if (token && !d.known.has(hashScreenToken(token))) {
        const u = d.unknown.verdict(ip);
        if (!u.ok) {
          req.log.warn({ ipKey: ip }, 'requests with unknown tokens throttled');
          throw throttled(u.retryAfterSec);
        }
        charges.set(req, { ip, receipt: d.unknown.record(ip) });
      }
      const v = perToken.hit(token ? hashScreenToken(token) : `ip:${ip}`);
      if (!v.ok) {
        refundCharge(req);
        throw throttled(v.retryAfterSec);
      }
    },
    preHandler: async (req: FastifyRequest) => {
      try {
        await d.requireScreen(req);
      } catch (e) {
        // 401 keeps the charge (a failed guess); anything else (database) gives it back.
        if (!(e instanceof AppError && e.statusCode === 401)) refundCharge(req);
        throw e;
      }
      refundCharge(req);
    },
  });
  const refundCharge = (req: FastifyRequest) => {
    const c = charges.get(req);
    if (!c) return;
    charges.delete(req);
    d.unknown.refund(c.ip, c.receipt);
  };

  app.get('/api/player/state', tokenHooks(stateByToken, { body: false }), async (req, reply) => {
    const s = req.screen!;
    // A successful read is also a sign of life (ADR 0005 section 3), a 304 included.
    await d.liveness.touch(s.id, s.organizationId, null);
    // Organization and floor come from the screen row read on THIS request; they are the cache key.
    const cached = await d.stateCache.get(s.organizationId, stateScopeKey(s), () =>
      buildPlayerStateBody(
        d.db,
        s,
        (msg) => req.log.warn(msg),
        d.alerts,
        d.queue,
        d.embedOwn,
        clock,
      ),
    );
    reply.header('etag', cached.etag);
    // The answer depends on the Bearer token (and only through it on the organization/floor).
    const vary = reply.getHeader('vary');
    reply.header('vary', vary ? `${String(vary)}, Authorization` : 'Authorization');
    // A 304 carries no `serverTime`: the player takes its clock from 200s and heartbeats only.
    if (etagMatches(req.headers['if-none-match'], cached.etag)) return reply.status(304).send();
    reply.type('application/json; charset=utf-8');
    return reply.send(spliceState(new Date(clock()).toISOString(), cached.rest));
  });

  app.post('/api/player/heartbeat', tokenHooks(beatByToken, { body: true }), async (req) => {
    const beat = validate(req).body(heartbeatSchema);
    const s = req.screen!;
    await d.liveness.touch(s.id, s.organizationId, beat);
    return { serverTime: new Date(clock()).toISOString() };
  });
}
