// Realtime channel messages (ADR 0012 section 1). The socket carries NO data: `changed` is an
// opaque number and the client refetches `/api/player/state` (one source of truth, one ETag).
import { z } from 'zod';

export const REALTIME_PROTOCOL_VERSION = 1;

/** Largest frame the server accepts from a client (`maxPayload`); also the auth message limit. */
export const REALTIME_MAX_CLIENT_BYTES = 1024;

/** Close codes of `/ws/player` (the player maps them to behaviour; the proxy never sees them). */
export const REALTIME_CLOSE = {
  /** Replaced by a newer socket of the same screen, or the screen was re-bound: reconnect. */
  replaced: 4000,
  /** Unknown/revoked token, deleted screen or organization: confirm with pairStatus, then relapse. */
  unauthorized: 4401,
  /** No `auth` message in time. */
  authTimeout: 4408,
  /** A limit was hit: back off (60 s) and keep the token. */
  limit: 4429,
  /** Protocol violation (not JSON, wrong message, binary frame, too many control frames). */
  protocol: 1008,
  /** Frame over the limit (sent by the websocket library itself). */
  tooBig: 1009,
  /** Server shutdown. */
  goingAway: 1001,
  /** Unexpected server error while authenticating (transient: reconnect with backoff). */
  internalError: 1011,
  /** Evicted while unauthenticated because the server is full of such sockets (transient). */
  busy: 1013,
} as const;

export const helloMessageSchema = z.object({
  type: z.literal('hello'),
  v: z.literal(REALTIME_PROTOCOL_VERSION),
  version: z.number().int().nonnegative(),
});

export const changedMessageSchema = z.object({
  type: z.literal('changed'),
  version: z.number().int().nonnegative(),
});

/**
 * Application-level keep-alive every 25 s: a browser cannot see protocol pings, so without it a
 * half-open socket looks healthy forever. It carries the current version (cheap resync).
 */
export const tickMessageSchema = z.object({
  type: z.literal('tick'),
  version: z.number().int().nonnegative(),
});

export const revokedMessageSchema = z.object({ type: z.literal('revoked') });

export const serverMessageSchema = z.discriminatedUnion('type', [
  helloMessageSchema,
  changedMessageSchema,
  tickMessageSchema,
  revokedMessageSchema,
]);
export type ServerMessage = z.infer<typeof serverMessageSchema>;

/** The only message a client may send (first, within 5 s); pong frames are not messages. */
export const authMessageSchema = z.strictObject({
  type: z.literal('auth'),
  // Shape is checked by the server like the HTTP Bearer token; a wrong shape is just "unknown".
  token: z.string().min(1).max(256),
});
export type AuthMessage = z.infer<typeof authMessageSchema>;
