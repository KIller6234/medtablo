// GET /ws/player (ADR 0012 sections 1-3): one socket per paired screen; the server only says
// "something changed" (a number), the player refetches /api/player/state. PUBLIC route with its
// own authentication: the first message `{type:"auth", token}` (never the URL, never a header),
// plus a manual Origin check (the CSRF hook does not see GET upgrades) and per-IP limits that run
// BEFORE the upgrade. `clientIp(req)` is the only source of the client address.
import websocket from '@fastify/websocket';
import { REALTIME_CLOSE, REALTIME_MAX_CLIENT_BYTES, authMessageSchema } from '@medtablo/shared';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RawData, WebSocket } from 'ws';
import { ipBucketKey, type ClientIpResolver } from '../client-ip.js';
import type { Config } from '../config.js';
import { AppError } from '../http-errors.js';
import type { ScreenAuth } from '../screens/screen-auth.js';
import { createAdmission, type Admission } from './admission.js';
import { DEFAULT_WS_LIMITS, type WsLimits } from './limits.js';
import { createConn, type Conn, type Registry } from './registry.js';
import type { Versions } from './versions.js';

export const WS_PLAYER_PATH = '/ws/player';

declare module 'fastify' {
  interface FastifyInstance {
    /** Counters of the socket admission (tests and the stats line). */
    wsAdmission: Admission;
  }
}

export interface RealtimeDeps {
  config: Config;
  clientIp: ClientIpResolver;
  screenAuth: ScreenAuth;
  registry: Registry;
  versions: Versions;
  clock: () => number;
  limits?: Partial<WsLimits>;
}

const rawText = (data: RawData): string => {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
};

/**
 * The WebSocket plugin, its heartbeat timer and the shutdown. MUST be registered BEFORE every other
 * `onRequest` hook (see app.ts). Three layers keep an upgrade that is not a legitimate
 * `GET /ws/player` from holding a descriptor (each one alone has been seen to leak):
 *  1. an `upgrade` listener that runs BEFORE the plugin's own: any other method or path (exact,
 *     raw, case-sensitive: `/ws/player/`, `%zz`, absolute-form, `/api/health`) is destroyed at
 *     once; a pre-handshake timeout covers everything else (ws removes it on accept);
 *  2. an `onRequest` hook that destroys an upgrade routed to anything but the socket route;
 *  3. `frameworkErrors` (app.ts) for `onBadUrl`, which runs no hook at all.
 * The plugin itself destroys the socket in `onResponse` only for requests it marked (`req.ws`),
 * hence the registration order.
 */
export async function registerWebsocketPlugin(
  app: FastifyInstance,
  d: { registry: Registry; limits?: Partial<WsLimits> },
): Promise<void> {
  const limits: WsLimits = { ...DEFAULT_WS_LIMITS, ...d.limits };
  const { registry } = d;
  // Heartbeat for Cloudflare's ~100 s idle limit, dead-peer detection and slow-client cut-off.
  const sweepTimer = setInterval(() => registry.sweep(), limits.pingIntervalMs);
  sweepTimer.unref();
  const statsTimer = setInterval(() => {
    app.log.info({ ...registry.stats(), ...app.wsAdmission?.stats() }, 'ws stats');
  }, 60_000);
  statsTimer.unref();

  app.server.prependListener('upgrade', (req: IncomingMessage, socket: Duplex) => {
    const path = (req.url ?? '').split('?', 1)[0];
    if (req.method !== 'GET' || path !== WS_PLAYER_PATH) {
      socket.destroy();
      return;
    }
    // `ws.handleUpgrade` resets this to 0 when it accepts the socket.
    (socket as Socket).setTimeout?.(limits.preHandshakeMs, () => socket.destroy());
  });

  await app.register(websocket, {
    options: {
      maxPayload: REALTIME_MAX_CLIENT_BYTES,
      perMessageDeflate: false,
    },
    // Protocol violations of a peer (oversize frame, bad UTF-8, invalid RSV bits, a reset) are the
    // peer's problem, not ours: debug level, no stack, never a payload. The plugin's default logs
    // each one at error WITH the stack (one cheap frame = one alert-level line).
    errorHandler(error, socket, request) {
      const code = (error as { code?: unknown }).code;
      const peer =
        typeof code === 'string' && (code.startsWith('WS_ERR_') || /^E[A-Z]+$/.test(code));
      if (peer) request.log.debug({ code }, 'ws peer error');
      else request.log.error({ err: error.name }, 'ws handler error');
      // The close frame (if any) is already queued; make sure the slot is freed. Unref'ed: it
      // must never keep the process alive, and terminating a closed socket is a no-op.
      setTimeout(() => socket.terminate(), limits.closeGraceMs).unref();
    },
    // Without this the HTTP server waits for the open sockets forever (ws waits up to 30 s for
    // the peer's close frame). Everything gets 1001, stragglers are terminated after the grace.
    preClose: async () => {
      clearInterval(sweepTimer);
      clearInterval(statsTimer);
      registry.closeAll(REALTIME_CLOSE.goingAway);
      const wss = app.websocketServer;
      for (const c of wss.clients) c.close(REALTIME_CLOSE.goingAway);
      const until = Date.now() + limits.closeGraceMs;
      while (wss.clients.size > 0 && Date.now() < until) {
        await new Promise((r) => setTimeout(r, 10));
      }
      for (const c of wss.clients) c.terminate();
    },
  });
  // Layer 2: right after the plugin marked the request, before any other hook can answer.
  app.addHook('onRequest', async (req) => {
    if (req.ws && req.routeOptions.url !== WS_PLAYER_PATH) {
      req.raw.socket.destroy();
      throw new AppError(404, 'not_found', 'Не знайдено');
    }
  });
  app.addHook('onClose', async () => {
    clearInterval(sweepTimer);
    clearInterval(statsTimer);
  });
}

export async function registerRealtime(app: FastifyInstance, d: RealtimeDeps): Promise<void> {
  const limits: WsLimits = { ...DEFAULT_WS_LIMITS, ...d.limits };
  const { registry } = d;
  const admission = createAdmission(limits, d.clock);
  app.decorate('wsAdmission', admission);
  // Application keep-alive: the only way a browser can notice a half-open socket (see `tick`).
  const tickTimer = setInterval(
    () => registry.tick((org) => d.versions.get(org)),
    limits.tickIntervalMs,
  );
  tickTimer.unref();
  app.addHook('onClose', async () => clearInterval(tickTimer));
  const allowedOrigins = new Set([
    ...d.config.corsOrigins,
    ...(d.config.publicUrl ? [d.config.publicUrl] : []),
  ]);

  // A flood must not become a log flood: one line per key per minute, with how many were skipped.
  const refusals = new Map<string, { start: number; suppressed: number }>();
  const logRefusal = (req: FastifyRequest, key: string, msg: string): void => {
    const now = d.clock();
    const e = refusals.get(key);
    if (e && now - e.start < 60_000) {
      e.suppressed += 1;
      return;
    }
    refusals.delete(key);
    refusals.set(key, { start: now, suppressed: 0 });
    while (refusals.size > 10_000) {
      const first = refusals.keys().next().value;
      if (first === undefined) break;
      refusals.delete(first);
    }
    req.log.warn({ ipKey: key, suppressedBefore: e?.suppressed ?? 0 }, msg);
  };

  /** Everything that can be decided before a socket exists (ADR order: Origin, IP). */
  const gate = async (req: FastifyRequest): Promise<void> => {
    if (!req.ws) throw new AppError(404, 'not_found', 'Не знайдено'); // plain GET, not an upgrade
    const origin = req.headers.origin;
    // Absent Origin = a non-browser client (Android WebView sends its own). `null` and foreign
    // origins are refused. Not authentication (the token is): parity with the HTTP CSRF rules.
    if (origin !== undefined && !allowedOrigins.has(origin)) {
      req.log.debug('ws upgrade refused: origin');
      throw new AppError(403, 'csrf_origin', 'Запит відхилено: недозволене джерело (Origin)');
    }
    const ip = ipBucketKey(d.clientIp(req));
    const verdict = admission.attempt(ip);
    if (!verdict.ok) {
      logRefusal(req, ip, 'ws connection refused (limit)');
      throw new AppError(verdict.status, 'rate_limited', 'Забагато підключень, спробуйте пізніше', {
        retryAfterSec: verdict.retryAfterSec,
      });
    }
  };

  app.get(
    WS_PLAYER_PATH,
    // HEAD cannot upgrade: no HEAD twin (it would also appear in the route table).
    { websocket: true, exposeHeadRoute: false, onRequest: gate },
    (socket: WebSocket, req: FastifyRequest) => onConnection(socket, req),
  );

  function onConnection(socket: WebSocket, req: FastifyRequest): void {
    const ip = ipBucketKey(d.clientIp(req));
    const log = req.log;
    let conn: Conn | null = null;
    let authenticating = false;
    let gone = false;
    let killTimer: NodeJS.Timeout | null = null;
    let frames = { start: d.clock(), count: 0 };

    /** Close with a code; a peer that never answers is cut after the grace period. */
    function shut(code: number): void {
      if (gone || killTimer) return;
      try {
        socket.close(code);
      } catch {
        socket.terminate();
        return;
      }
      // Unref'ed and cleared on 'close': it never keeps the process alive.
      killTimer = setTimeout(() => socket.terminate(), limits.closeGraceMs);
      killTimer.unref();
    }

    const handle = {
      evict: () => {
        logRefusal(req, 'unauth-process', 'ws unauthenticated socket evicted (process cap)');
        shut(REALTIME_CLOSE.busy);
      },
    };
    const admitted = admission.admit(ip, handle);
    if (!admitted.ok) {
      logRefusal(req, ip, 'ws connection refused (limit)');
      socket.close(admitted.status === 503 ? REALTIME_CLOSE.busy : REALTIME_CLOSE.limit);
      setTimeout(() => socket.terminate(), limits.closeGraceMs).unref();
      return;
    }

    const authTimer = setTimeout(() => {
      if (!conn) shut(REALTIME_CLOSE.authTimeout);
    }, limits.authTimeoutMs);
    authTimer.unref();

    // Client ping/pong frames are not messages; a flood of them is still work.
    const control = (): void => {
      const now = d.clock();
      if (now - frames.start >= 60_000) frames = { start: now, count: 0 };
      if (++frames.count > limits.controlFramesPerMin) shut(REALTIME_CLOSE.protocol);
    };
    socket.on('ping', control);
    socket.on('pong', () => {
      if (conn) registry.pong(conn);
      control();
    });

    socket.on('message', (data: RawData, isBinary: boolean) => {
      // The only message is the first one, as text. Anything else (second message, binary) ends it.
      if (isBinary || authenticating || conn) return shut(REALTIME_CLOSE.protocol);
      let parsed;
      try {
        parsed = authMessageSchema.safeParse(JSON.parse(rawText(data)));
      } catch {
        return shut(REALTIME_CLOSE.protocol);
      }
      if (!parsed.success) return shut(REALTIME_CLOSE.protocol);
      authenticating = true;
      admission.pin(ip, handle); // a lookup is in flight: not a candidate for eviction
      authenticate(parsed.data.token).catch((err: unknown) => {
        // The name only: a message may echo values. A throw must never become an unhandled
        // rejection (it would take the whole process down).
        log.error({ err: err instanceof Error ? err.name : 'unknown' }, 'ws auth failed');
        shut(REALTIME_CLOSE.internalError);
      });
    });

    async function authenticate(token: string): Promise<void> {
      const mark = registry.mark();
      // Dead/closing sockets cost no lookup; a full lookup queue refuses at once.
      const dead = () => gone || killTimer !== null || socket.readyState !== 1;
      const result = await d.screenAuth.authenticate(token, ip, dead);
      // A socket that died or is closing while the lookup ran must not register (it could evict
      // a healthy socket of the same screen).
      if (gone || killTimer || socket.readyState !== 1) return;
      if (!result.ok) {
        if (result.reason === 'busy') {
          logRefusal(req, 'auth-queue', 'ws auth refused (lookup queue full)');
          return shut(REALTIME_CLOSE.busy);
        }
        return shut(
          result.reason === 'throttled' ? REALTIME_CLOSE.limit : REALTIME_CLOSE.unauthorized,
        );
      }
      const s = result.screen;
      // Deleted / re-bound / organization closed while the lookup was in flight: no ghost socket.
      const revoked = registry.revokedSince(s.id, s.organizationId, mark);
      if (revoked !== null) return shut(revoked);
      // At a cap a screen that already holds a socket REPLACES its oldest one (a zombie of a
      // half-open drop must not lock the screen out); any other screen is refused.
      const full =
        registry.countOrganization(s.organizationId) >= limits.perOrganization ||
        registry.stats().sockets >= limits.perProcess;
      if (full && !registry.dropOldest(s.id)) {
        logRefusal(req, `cap:${s.organizationId}`, 'ws authenticated socket refused (cap)');
        return shut(REALTIME_CLOSE.limit);
      }
      conn = createConn(socket, s.id, s.organizationId);
      clearTimeout(authTimer);
      admission.authenticated(ip, handle);
      registry.add(conn); // evicts (4000) the oldest socket of this screen over the cap
      log.debug({ screenId: s.id }, 'ws open');
      registry.hello(conn, d.versions.get(s.organizationId));
    }

    socket.on('close', (code: number) => {
      gone = true;
      clearTimeout(authTimer);
      if (killTimer) clearTimeout(killTimer);
      if (conn?.killTimer) clearTimeout(conn.killTimer);
      if (conn) registry.remove(conn);
      admission.release(ip, conn === null, handle);
      log.debug({ screenId: conn?.screenId, code }, 'ws close');
    });
  }
}
