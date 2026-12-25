import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { unscopedAuthRepo } from '../auth/unscoped.js';
import type { PrismaClient } from '../db.js';
import { AppError } from '../http-errors.js';
import type { KnownTokens } from './known-tokens.js';

export interface ScreenIdentity {
  id: string;
  organizationId: string;
  floorId: string | null;
  /** The board the screen draws and, for an education screen, its group (null = all) and branch (ADR 0051). */
  template?: string;
  eduGroupId?: string | null;
  eduAllBranches?: boolean;
  /** The venue of a sport screen (null = all venues), ADR 0052. */
  sportVenueId?: string | null;
  /** The hall of a culture screen (null = all halls), ADR 0053. */
  cultureVenueId?: string | null;
  /** The stop of a transport screen (null = all stops), ADR 0054. */
  transportStopId?: string | null;
  branchId?: string | null;
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by requireScreen; the screen token authenticates nothing else. */
    screen: ScreenIdentity | null;
  }
}

/** A well-formed screen token (`st_` + 43 base64url characters); checked before any lookup. */
export const SCREEN_TOKEN_RE = /^st_[A-Za-z0-9_-]{43}$/;
// One definition of the token shape: the Bearer pattern is built from it.
const BEARER = new RegExp(`^Bearer (${SCREEN_TOKEN_RE.source.slice(1, -1)})$`);

/** The token from `Authorization: Bearer` only; never from a query string, cookie or body. */
export function bearerToken(req: FastifyRequest): string | null {
  const m = BEARER.exec(req.headers.authorization ?? '');
  return m ? m[1]! : null;
}

export const hashScreenToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const invalidScreenToken = () =>
  new AppError(401, 'invalid_screen_token', 'Екран не підключено або токен відкликано');

/**
 * preHandler: authenticates a screen by its Bearer token (SHA-256 looked up in the database on
 * every request, so deleting the screen revokes it at once) and sets `req.screen`.
 */
export function createRequireScreen(db: PrismaClient, known: KnownTokens) {
  const resolve = createResolveScreen(db, known);
  return async function requireScreen(req: FastifyRequest): Promise<void> {
    const token = bearerToken(req);
    if (!token) throw invalidScreenToken();
    const screen = await resolve(token);
    if (!screen) throw invalidScreenToken();
    req.screen = screen;
  };
}

/**
 * The token -> screen core shared by HTTP (`requireScreen`) and the WebSocket (ADR 0012 section 2),
 * so the two cannot diverge: SHA-256 lookup on EVERY call (no cache: deleting the screen revokes
 * the token at once), a screen of a soft-deleted organization is refused. Null = unknown.
 */
export function createResolveScreen(db: PrismaClient, known: KnownTokens) {
  const repo = unscopedAuthRepo(db);
  return async function resolveScreen(token: string): Promise<ScreenIdentity | null> {
    const hash = hashScreenToken(token);
    const row = await repo.findScreenByTokenHash(hash);
    if (!row || row.organization.deletedAt) {
      known.delete(hash);
      return null;
    }
    known.add(hash);
    // Only a sector board is placed by branch (ADR 0051, 0052); the medical one never reads branches.
    const branchId =
      row.template === 'education' ||
      row.template === 'sport' ||
      row.template === 'culture' ||
      row.template === 'transport'
        ? await repo.findScreenBranch(row.id)
        : undefined;
    return {
      id: row.id,
      organizationId: row.organizationId,
      floorId: row.floorId,
      template: row.template,
      eduGroupId: row.eduGroupId,
      eduAllBranches: row.eduAllBranches,
      sportVenueId: row.sportVenueId,
      cultureVenueId: row.cultureVenueId,
      transportStopId: row.transportStopId,
      ...(branchId !== undefined ? { branchId } : {}),
      name: row.name,
    };
  };
}
