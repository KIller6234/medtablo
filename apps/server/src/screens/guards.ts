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
  name: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by requireScreen; the screen token authenticates nothing else. */
    screen: ScreenIdentity | null;
  }
}

const BEARER = /^Bearer (st_[A-Za-z0-9_-]{43})$/;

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
  const repo = unscopedAuthRepo(db);
  return async function requireScreen(req: FastifyRequest): Promise<void> {
    const token = bearerToken(req);
    if (!token) throw invalidScreenToken();
    const hash = hashScreenToken(token);
    const row = await repo.findScreenByTokenHash(hash);
    if (!row || row.organization.deletedAt) {
      known.delete(hash);
      throw invalidScreenToken();
    }
    known.add(hash);
    req.screen = {
      id: row.id,
      organizationId: row.organizationId,
      floorId: row.floorId,
      name: row.name,
    };
  };
}
