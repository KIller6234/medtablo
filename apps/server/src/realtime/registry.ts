// Connection registry (ADR 0012 section 3): which authenticated sockets belong to which
// organization and screen, and the fan-out of "changed". Pure: it knows nothing about HTTP, the
// database or the `ws` library, only the few members of `SocketLike` (fake sockets in unit tests).
import { REALTIME_CLOSE, REALTIME_PROTOCOL_VERSION, type ServerMessage } from '@medtablo/shared';

const OPEN = 1;

export interface SocketLike {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string, cb?: (err?: Error) => void): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  ping(): void;
}

export interface Conn {
  readonly socket: SocketLike;
  readonly screenId: string;
  readonly organizationId: string;
  /** Pings sent and not yet answered. */
  awaitingPongs: number;
  /** A message is still being written: newer versions wait here (latest wins, no backlog). */
  sending: boolean;
  pending: number | null;
  /** Forces the socket down when a closing peer never answers (cleared by the owner on 'close'). */
  killTimer: NodeJS.Timeout | null;
}

export function createConn(socket: SocketLike, screenId: string, organizationId: string): Conn {
  return {
    socket,
    screenId,
    organizationId,
    awaitingPongs: 0,
    sending: false,
    pending: null,
    killTimer: null,
  };
}

export interface RegistryOptions {
  maxBufferedBytes?: number;
  maxMissedPongs?: number;
  /** Per screen (the oldest is evicted when exceeded). */
  perScreen?: number;
  /** A closing socket that does not answer is terminated after this (default 2 s). */
  closeGraceMs?: number;
}

const json = (m: ServerMessage) => JSON.stringify(m);

export function createRegistry(o: RegistryOptions = {}) {
  const maxBuffered = o.maxBufferedBytes ?? 16 * 1024;
  const maxMissed = o.maxMissedPongs ?? 2;
  const perScreen = o.perScreen ?? 2;
  const closeGraceMs = o.closeGraceMs ?? 2_000;
  const byOrg = new Map<string, Set<Conn>>();
  const byScreen = new Map<string, Conn[]>(); // oldest first
  let total = 0;
  // Revocations of the last moments, for authentications that were in flight when the screen was
  // deleted/re-bound/its organization closed (no ghost registration after the lookup returns).
  // Bounded FIFO: only entries younger than the auth deadline matter.
  let seq = 0;
  const revoked = new Map<string, { seq: number; code: number }>();
  const REVOKED_CAP = 1000;
  function noteRevoked(key: string, code: number): void {
    revoked.delete(key);
    revoked.set(key, { seq: ++seq, code });
    while (revoked.size > REVOKED_CAP) {
      const first = revoked.keys().next().value;
      if (first === undefined) break;
      revoked.delete(first);
    }
  }

  const isOpen = (c: Conn) => c.socket.readyState === OPEN;

  function safeClose(c: Conn, code: number): void {
    try {
      c.socket.close(code);
    } catch {
      c.socket.terminate();
      return;
    }
    // The peer must answer the close frame; otherwise it would hold its slot for ws's own 30 s.
    c.killTimer = setTimeout(() => c.socket.terminate(), closeGraceMs);
    c.killTimer.unref();
  }

  /** One message at a time per socket; while one is in flight only the newest version is kept. */
  function deliver(c: Conn, version: number, type: 'hello' | 'changed' | 'tick'): void {
    if (!isOpen(c)) return;
    if (c.socket.bufferedAmount > maxBuffered) {
      c.socket.terminate(); // it will reconnect and resync (hello carries the version)
      return;
    }
    if (c.sending) {
      c.pending = version; // "changed" is idempotent: a newer number replaces an older one
      return;
    }
    c.sending = true;
    const msg: ServerMessage =
      type === 'hello'
        ? { type: 'hello', v: REALTIME_PROTOCOL_VERSION, version }
        : type === 'tick'
          ? { type: 'tick', version }
          : { type: 'changed', version };
    try {
      c.socket.send(json(msg), (err) => {
        c.sending = false;
        if (err) {
          c.socket.terminate();
          return;
        }
        if (c.pending !== null) {
          const next = c.pending;
          c.pending = null;
          deliver(c, next, 'changed');
        }
      });
    } catch {
      c.sending = false;
      c.socket.terminate();
    }
  }

  function detach(c: Conn): boolean {
    const set = byOrg.get(c.organizationId);
    if (!set || !set.delete(c)) return false;
    if (set.size === 0) byOrg.delete(c.organizationId);
    const list = byScreen.get(c.screenId);
    if (list) {
      const i = list.indexOf(c);
      if (i >= 0) list.splice(i, 1);
      if (list.length === 0) byScreen.delete(c.screenId);
    }
    total -= 1;
    return true;
  }

  function revoke(c: Conn, code: number, withMessage: boolean): void {
    detach(c);
    if (withMessage && isOpen(c)) {
      try {
        c.socket.send(json({ type: 'revoked' }));
      } catch {
        // closing anyway
      }
    }
    safeClose(c, code);
  }

  function closeScreenWith(screenId: string, code: number, withMessage: boolean): number {
    noteRevoked(`s:${screenId}`, code);
    const list = [...(byScreen.get(screenId) ?? [])];
    for (const c of list) revoke(c, code, withMessage);
    return list.length;
  }

  return {
    /** Registers an authenticated socket; returns the sockets evicted by the per-screen cap. */
    add(c: Conn): Conn[] {
      let set = byOrg.get(c.organizationId);
      if (!set) byOrg.set(c.organizationId, (set = new Set()));
      set.add(c);
      const list = byScreen.get(c.screenId) ?? [];
      list.push(c);
      byScreen.set(c.screenId, list);
      total += 1;
      const evicted: Conn[] = [];
      while (list.length > perScreen) {
        const old = list[0]!;
        detach(old);
        evicted.push(old);
      }
      for (const old of evicted) safeClose(old, REALTIME_CLOSE.replaced);
      return evicted;
    },
    remove: detach,
    hello(c: Conn, version: number): void {
      deliver(c, version, 'hello');
    },
    /**
     * `changed` to every socket of the organization. The cache is per (organization, floor), so
     * all screens are told and the ETag/304 answer settles the rest; the message has no data.
     */
    publish(organizationId: string, version: number): void {
      const set = byOrg.get(organizationId);
      if (!set) return;
      for (const c of [...set]) deliver(c, version, 'changed');
    },
    /** Screen deleted: `revoked` + 4401 on every socket of it. */
    closeScreen: (screenId: string): number =>
      closeScreenWith(screenId, REALTIME_CLOSE.unauthorized, true),
    /** Screen re-bound: close (4000, no message) and let the player reconnect and refetch. */
    closeScreenForRebind: (screenId: string): number =>
      closeScreenWith(screenId, REALTIME_CLOSE.replaced, false),
    /** Organization soft-deleted: `revoked` + 4401 on all of its sockets. */
    closeOrganization(organizationId: string): number {
      noteRevoked(`o:${organizationId}`, REALTIME_CLOSE.unauthorized);
      const set = [...(byOrg.get(organizationId) ?? [])];
      for (const c of set) revoke(c, REALTIME_CLOSE.unauthorized, true);
      return set.length;
    },
    /** Shutdown: every authenticated socket gets a close frame (1001). */
    closeAll(code: number = REALTIME_CLOSE.goingAway): void {
      for (const set of [...byOrg.values()]) for (const c of [...set]) revoke(c, code, false);
    },
    /** Take a number BEFORE an asynchronous authentication, ask `revokedSince` after it. */
    mark: (): number => seq,
    /** Close code if the screen (or its organization) was revoked/re-bound after `since`, else null. */
    revokedSince(screenId: string, organizationId: string, since: number): number | null {
      const a = revoked.get(`s:${screenId}`);
      const b = revoked.get(`o:${organizationId}`);
      const hit = [a, b].filter((x) => x !== undefined && x.seq > since);
      if (hit.length === 0) return null;
      return hit.sort((x, y) => y!.seq - x!.seq)[0]!.code;
    },
    /** The screen's oldest socket is a zombie of a reconnect: close it (4000) to make room. */
    dropOldest(screenId: string): boolean {
      const old = byScreen.get(screenId)?.[0];
      if (!old) return false;
      detach(old);
      safeClose(old, REALTIME_CLOSE.replaced);
      return true;
    },
    /** Pong received. */
    pong(c: Conn): void {
      c.awaitingPongs = 0;
    },
    /**
     * Application keep-alive (every 25 s): the current version of each socket's organization.
     * Same one-in-flight rule as `changed`, so a slow client never gets a backlog.
     */
    tick(versionOf: (organizationId: string) => number): void {
      for (const [org, set] of [...byOrg]) {
        const version = versionOf(org);
        for (const c of [...set]) deliver(c, version, 'tick');
      }
    },
    /** One heartbeat tick: terminate dead or slow sockets, ping the rest. */
    sweep(): void {
      for (const set of [...byOrg.values()]) {
        for (const c of [...set]) {
          if (!isOpen(c)) continue;
          if (c.awaitingPongs >= maxMissed || c.socket.bufferedAmount > maxBuffered) {
            c.socket.terminate();
            continue;
          }
          c.awaitingPongs += 1;
          try {
            c.socket.ping();
          } catch {
            c.socket.terminate();
          }
        }
      }
    },
    countOrganization: (id: string) => byOrg.get(id)?.size ?? 0,
    countScreen: (id: string) => byScreen.get(id)?.length ?? 0,
    stats: () => ({ sockets: total, organizations: byOrg.size, screens: byScreen.size }),
  };
}
export type Registry = ReturnType<typeof createRegistry>;
