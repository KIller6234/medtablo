// The change pipeline (ADR 0012 decision 5): every content write passes the tenant extension,
// which calls `onWrite`; here that only MARKS the request dirty and bumps the organization
// version at once (so the state cache stops serving the old body). After the handler finished
// (its transactions are committed or rolled back) the request is settled: the version is bumped
// AGAIN (a body built between the write and the commit is dropped) and a debounced publish is
// scheduled. Over-notification is harmless (the board refetches and gets a 304); under-
// notification is the bug, and a write cannot skip the extension.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WriteHooks } from '../tenant.js';
import { createPublisher, NOOP_SINK, type PublishSink } from './publisher.js';
import { createVersions, type Versions } from './versions.js';

declare module 'fastify' {
  interface FastifyInstance {
    changes: Changes;
  }
}

export interface ChangesOptions {
  /** 5.1b: the WebSocket registry. Default: nothing. */
  publish?: PublishSink;
  debounceMs?: number;
  maxWaitMs?: number;
  /** Test seam: first version of every organization. */
  initialVersion?: number;
  onError?: (err: unknown) => void;
  /** Clock of `settledAt`; MUST be the clock of the state cache (default `Date.now` for both). */
  now?: () => number;
}

export function createChanges(o: ChangesOptions = {}) {
  const versions: Versions = createVersions(o.initialVersion);
  const publisher = createPublisher({
    sink: o.publish ?? NOOP_SINK,
    version: versions.get,
    ...(o.debounceMs !== undefined ? { debounceMs: o.debounceMs } : {}),
    ...(o.maxWaitMs !== undefined ? { maxWaitMs: o.maxWaitMs } : {}),
    ...(o.onError ? { onError: o.onError } : {}),
  });
  const now = o.now ?? Date.now;
  const dirty = new WeakMap<FastifyRequest, Set<string>>();
  // When each organization's last write settled (committed). Taken BEFORE the second bump, so a
  // build that started before this moment may have read pre-commit rows (state cache: no joining).
  const settledAt = new Map<string, number>();

  return {
    versions,
    publisher,
    settledAt: (organizationId: string): number => settledAt.get(organizationId) ?? -Infinity,
    /** Write hooks of one request: mark dirty + early bump. */
    hooksFor(req: FastifyRequest): WriteHooks {
      return {
        onWrite(organizationId) {
          let set = dirty.get(req);
          if (!set) dirty.set(req, (set = new Set()));
          set.add(organizationId);
          versions.bump(organizationId);
        },
      };
    },
    /** Request finished (committed or not): second bump and a debounced publish. */
    settle(req: FastifyRequest): void {
      const set = dirty.get(req);
      if (!set) return;
      dirty.delete(req);
      for (const id of set) {
        settledAt.set(id, now());
        versions.bump(id);
        publisher.schedule(id);
      }
    },
    /**
     * For code without a request (jobs, scripts): call AFTER your own commit. One bump, then the
     * debounced publish.
     */
    touch(organizationId: string): void {
      settledAt.set(organizationId, now());
      versions.bump(organizationId);
      publisher.schedule(organizationId);
    },
  };
}
export type Changes = ReturnType<typeof createChanges>;

export function registerChanges(app: FastifyInstance, o: ChangesOptions = {}): Changes {
  const changes = createChanges({
    onError: (err) => app.log.error({ err }, 'realtime publish failed'),
    ...o,
  });
  app.decorate('changes', changes);
  // `onSend` (not `onResponse`): it runs after the handler has awaited its transactions, like
  // `onResponse`, but BEFORE the client can see the answer, so a read right after a write never
  // meets the pre-commit body (ADR 0012 amendment 1).
  app.addHook('onSend', async (req, _reply, payload) => {
    changes.settle(req);
    return payload;
  });
  // Safety net, idempotent (settle() empties the request's set): a request that ends without
  // passing `onSend` (aborted by the client) must still publish what its writes changed.
  app.addHook('onRequestAbort', async (req) => changes.settle(req));
  app.addHook('onResponse', async (req) => changes.settle(req));
  app.addHook('onClose', async () => changes.publisher.close());
  return changes;
}
