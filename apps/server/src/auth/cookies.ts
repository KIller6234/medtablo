import type { FastifyReply } from 'fastify';
import type { Config } from '../config.js';

/**
 * Base name of the cabinet session cookie (ADR 0027). The retired `medtablo_session` is never read
 * again: a clinic user signs in once more after the update. Use `sessionCookieName(config)`.
 */
export const SESSION_COOKIE = 'medtablo_cabinet';

/** The cabinet API lives under /api; the cookie is not sent to anything else. */
export const SESSION_COOKIE_PATH = '/api';

/**
 * In production the `__Secure-` prefix makes a browser refuse the cookie unless it is `Secure`, and
 * refuse a copy set by a non-secure page. Over plain http (development) the prefix would drop the
 * cookie, so it is left off there.
 */
export const sessionCookieName = (config: Pick<Config, 'isProduction'>): string =>
  config.isProduction ? `__Secure-${SESSION_COOKIE}` : SESSION_COOKIE;

/** The cabinet cookie of the previous releases: `Path=/`, `SameSite=Lax`. Retired by ADR 0027. */
const LEGACY_SESSION_COOKIE = 'medtablo_session';

/**
 * Erases the retired cookie (it would sit in the browser until its expiry otherwise). Called on
 * sign-in and sign-out; it is never read by any guard, so this is housekeeping, not security.
 */
export function clearLegacySessionCookie(reply: FastifyReply, config: Config): void {
  reply.clearCookie(LEGACY_SESSION_COOKIE, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    path: '/',
  });
}

const attributes = (config: Config) => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: 'strict' as const,
  path: SESSION_COOKIE_PATH,
});

export function setSessionCookie(
  reply: FastifyReply,
  config: Config,
  token: string,
  maxAgeSec: number,
): void {
  reply.setCookie(sessionCookieName(config), token, { ...attributes(config), maxAge: maxAgeSec });
}

export function clearSessionCookie(reply: FastifyReply, config: Config): void {
  reply.clearCookie(sessionCookieName(config), attributes(config));
}
