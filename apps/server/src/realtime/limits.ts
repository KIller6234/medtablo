// Limits of the screen WebSocket (ADR 0012 section 2). Overridable in tests (`realtime.ws`).
export interface WsLimits {
  /**
   * Live sockets (any state) per IP bucket. One hospital NAT can hold up to ~200 screens (the
   * screen cap) plus a restart herd: this is NOT the CPU control (a refused handshake costs about
   * what any 404 costs); the brakes are the unknown-token budget, Cloudflare and nginx limit_req.
   */
  perIpLive: number;
  /** New connection attempts per IP bucket per minute. */
  perIpPerMin: number;
  /** Sockets that have not authenticated yet, per IP bucket (30 screens power on together). */
  perIpUnauth: number;
  /**
   * Unauthenticated sockets in the whole process. Above it the OLDEST one is evicted (1013) to make
   * room, so a botnet cannot keep real screens out, and unauthenticated sockets never use the
   * capacity of `perProcess`.
   */
  perProcessUnauth: number;
  /** A socket that has not finished the handshake (or is a refused upgrade) is destroyed after this. */
  preHandshakeMs: number;
  /** Token lookups running at once (a restart herd queues here, under the auth deadline). */
  authConcurrency: number;
  /** Authenticated sockets per screen; a newer one evicts the oldest (close 4000). */
  perScreen: number;
  /** Authenticated sockets per organization (the screen cap is 200). */
  perOrganization: number;
  /** AUTHENTICATED sockets in the whole process (memory: ~10-30 KB each). */
  perProcess: number;
  /** The `auth` message must arrive within this time. */
  authTimeoutMs: number;
  /** Server ping interval; Cloudflare drops an idle connection after ~100 s. */
  pingIntervalMs: number;
  /** Application `tick` message interval (a browser cannot see protocol pings). */
  tickIntervalMs: number;
  /** Pings in a row without a pong before the socket is terminated. */
  maxMissedPongs: number;
  /** Terminate a socket whose unsent data exceeds this (a slow or dead client). */
  maxBufferedBytes: number;
  /** Control frames (client ping/pong) tolerated per socket per minute. */
  controlFramesPerMin: number;
  /** Debounce is in the publisher; this is how long shutdown waits for clean closes. */
  closeGraceMs: number;
}

export const DEFAULT_WS_LIMITS: WsLimits = {
  perIpLive: 300,
  perIpPerMin: 600,
  perIpUnauth: 30,
  perProcessUnauth: 200,
  preHandshakeMs: 10_000,
  authConcurrency: 16,
  perScreen: 2,
  perOrganization: 250,
  perProcess: 2000,
  authTimeoutMs: 5_000,
  pingIntervalMs: 25_000,
  tickIntervalMs: 25_000,
  maxMissedPongs: 2,
  maxBufferedBytes: 16 * 1024,
  controlFramesPerMin: 30,
  closeGraceMs: 1_000,
};
