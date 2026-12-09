// Audit journal (task 1.5): who changed what. See docs/ARCHITECTURE.md "Audit journal".
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { SUPPORT_ACTOR } from '../auth/impersonation-policy.js';
import type { AuthEvent } from '../auth/service.js';
import type { ClientIpResolver } from '../client-ip.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { sanitizeDetails } from './redact.js';

/**
 * Optional per-request override a route handler can set. `details` must hold only trusted, short
 * facts (redacted by key and capped at ~2 KB, but never put request bodies in it). Handlers of
 * nested resources whose id param is not `id` (e.g. `/floors/:floorId/doctors`) set `entityId`.
 */
export interface AuditInfo {
  entity?: string;
  action?: string;
  entityId?: string;
  details?: Record<string, unknown>;
  /** Do not journal this request (a read-only POST such as a preview). */
  skip?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    audit: AuditInfo | null;
  }
  interface FastifyInstance {
    /**
     * Resolves when every journal write started by a finished request is done. The row is written
     * in `onResponse` (after the answer is sent, so a slow journal never delays the client); tests
     * and graceful shutdown wait here instead of sleeping.
     */
    auditIdle(): Promise<void>;
  }
}

export const MAX_LOGIN_LENGTH = 64;
const MAX_FIELD = 128;
/** A raw login field can contain a password typed in the wrong box: keep only a short prefix. */
export const truncateLogin = (login: string): string => login.slice(0, MAX_LOGIN_LENGTH);

export interface AuditEntry {
  organizationId: string;
  /**
   * `client` (default): a person of the organization. `system`: the server itself. Platform rows are
   * not written here: they go through the platform module with `before`/`after`/`reason`.
   */
  actorType?: 'client' | 'system';
  actor: string;
  userId?: string | null;
  action: string;
  entity?: string | null;
  entityId?: string | null;
  ip?: string | null;
  details?: Record<string, unknown>;
  /**
   * PlatformUser id of a support session (ADR 0019). The row is then written as the platform
   * support: fixed actor name, no user and no address (a staff member's address never reaches a
   * clinic, the database refuses it too).
   */
  impersonatedBy?: string;
}

const cut = (v: string | null | undefined) => (v == null ? null : v.slice(0, MAX_FIELD));

export function createAuditWriter(
  db: PrismaClient,
  log: FastifyBaseLogger,
  lockWindowMs = 5 * 60_000,
) {
  /** Never throws: a journal failure must not break the request. */
  async function write(e: AuditEntry): Promise<void> {
    try {
      if (e.impersonatedBy) {
        // The tenant client refuses `impersonatedBy` on purpose: only this branch may set it.
        await db.auditLog.create({
          data: {
            organizationId: e.organizationId,
            actorType: 'client',
            actor: SUPPORT_ACTOR,
            impersonatedBy: e.impersonatedBy,
            action: e.action,
            entity: cut(e.entity),
            entityId: cut(e.entityId),
            details: sanitizeDetails(e.details),
          },
        });
        return;
      }
      await forOrganization(db, e.organizationId, NOOP_HOOKS).auditLog.create({
        data: {
          organizationId: e.organizationId,
          actorType: e.actorType ?? 'client',
          actor: cut(e.actor) ?? '',
          userId: cut(e.userId),
          action: e.action,
          entity: cut(e.entity),
          entityId: cut(e.entityId),
          ip: cut(e.ip),
          details: sanitizeDetails(e.details),
        },
      });
    } catch (err) {
      // A lost row of a support session is a gap in what a clinic can see of a staff visit.
      log.error(
        { err, action: e.action, ...(e.impersonatedBy ? { supportSession: true } : {}) },
        e.impersonatedBy ? 'support audit write failed' : 'audit write failed',
      );
    }
  }

  // One `login_locked` row per account per lock window (brute force must not inflate the journal).
  const lockedUntil = new Map<string, number>();
  const LOCK_CAP = 10_000;
  const shouldWriteLocked = (key: string, now: number): boolean => {
    const until = lockedUntil.get(key);
    if (until !== undefined && until > now) return false;
    if (lockedUntil.size >= LOCK_CAP) {
      for (const [k, t] of lockedUntil) if (t <= now) lockedUntil.delete(k);
      if (lockedUntil.size >= LOCK_CAP) lockedUntil.clear();
    }
    lockedUntil.set(key, now + lockWindowMs);
    return true;
  };

  /** AuthOptions.onEvent adapter. Never throws. */
  async function onAuthEvent(ev: AuthEvent): Promise<void> {
    const base = { entity: 'session', ip: ev.ip };
    switch (ev.type) {
      case 'login_success':
        return write({
          ...base,
          organizationId: ev.user.organizationId,
          userId: ev.user.id,
          actor: ev.user.login,
          action: 'login',
        });
      case 'logout':
        return write({
          ...base,
          organizationId: ev.user.organizationId,
          userId: ev.user.id,
          actor: ev.user.login,
          action: 'logout',
        });
      case 'password_change_failed':
        return write({
          organizationId: ev.user.organizationId,
          userId: ev.user.id,
          actor: ev.user.login,
          action:
            ev.purpose === 'email'
              ? ev.locked
                ? 'email_change_locked'
                : 'email_change_failed'
              : ev.locked
                ? 'password_change_locked'
                : 'password_change_failed',
          entity: 'account',
          entityId: ev.user.id,
          ip: ev.ip,
        });
      case 'login_failed':
      case 'login_locked': {
        // Unknown login: the organization is not known, so there is nothing to scope the row to.
        // Only a counter-free pino line (no login text: it may be a mistyped password).
        if (!ev.organizationId) {
          log.warn({ event: ev.type, ip: ev.ip }, 'sign-in failure for unknown login');
          return;
        }
        if (
          ev.type === 'login_locked' &&
          !shouldWriteLocked(`${ev.organizationId}:${ev.login}`, Date.now())
        ) {
          return;
        }
        return write({
          ...base,
          organizationId: ev.organizationId,
          actor: truncateLogin(ev.login),
          action: ev.type,
        });
      }
    }
  }

  return { write, onAuthEvent };
}

export type AuditWriter = ReturnType<typeof createAuditWriter>;

/** `entity` is the first path segment after `/api`: `/api/doctors/:id` -> `doctors`. */
export function entityFromRoute(route: string): string | undefined {
  return route.split('/')[2];
}

const VERB: Record<string, string> = {
  POST: 'create',
  PUT: 'update',
  PATCH: 'update',
  DELETE: 'delete',
};

/** Change hook (the read route is `registerAuditRoutes`). `/api/auth/*` is skipped: sign-in/out are recorded through onEvent. */
export function registerAudit(
  app: FastifyInstance,
  deps: { writer: AuditWriter; clientIp: ClientIpResolver },
) {
  const { writer, clientIp } = deps;
  app.decorateRequest('audit', null);
  const pending = new Set<Promise<void>>();
  app.decorate('auditIdle', async () => {
    // One turn of the event loop lets an `onResponse` hook that has just been triggered start.
    await new Promise<void>((r) => setImmediate(r));
    while (pending.size > 0) await Promise.allSettled([...pending]);
  });

  app.addHook('onResponse', async (req, reply) => {
    const verb = VERB[req.method];
    const route = req.routeOptions?.url;
    if (!verb || !route || !route.startsWith('/api/') || route.startsWith('/api/auth/')) return;
    if (reply.statusCode >= 400 || !req.auth) return; // only successful, authenticated changes
    const info = req.audit;
    if (info?.skip) return;
    const params = (req.params ?? {}) as Record<string, unknown>;
    const idParam = typeof params.id === 'string' ? params.id : undefined;
    const user = req.auth.user;
    const write = writer.write({
      organizationId: user.organizationId,
      userId: user.id,
      actor: user.login,
      ...(req.auth.support ? { impersonatedBy: req.auth.support.byId } : {}),
      // The attributed client IP: the real client behind Cloudflare, the trusted hop otherwise.
      ip: clientIp(req),
      action: info?.action ?? verb,
      entity: info?.entity ?? entityFromRoute(route),
      entityId: info?.entityId ?? idParam,
      details: {
        ...(info?.details ?? {}),
        method: req.method,
        route,
        status: reply.statusCode,
      },
    });
    pending.add(write);
    try {
      await write;
    } finally {
      pending.delete(write);
    }
  });
}
