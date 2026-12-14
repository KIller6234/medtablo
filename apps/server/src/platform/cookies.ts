import type { FastifyReply } from 'fastify';
import type { Config } from '../config.js';
import { PLATFORM_SESSION_TTL_MS } from './service.js';

/** Base name of the platform session cookie (ADR 0027); use `platformCookieName(config)`. */
export const PLATFORM_COOKIE = 'medtablo_platform';

/** Same rule as the cabinet cookie: the `__Secure-` prefix only where the cookie is `Secure`. */
export const platformCookieName = (config: Pick<Config, 'isProduction'>): string =>
  config.isProduction ? `__Secure-${PLATFORM_COOKIE}` : PLATFORM_COOKIE;

const attributes = (config: Config) => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: 'strict' as const,
  // Only the platform API gets it. The cabinet cookie (path /api) is sent here too, which is why
  // the guard reads this cookie by name and never the other one.
  path: '/api/platform',
});

export function setPlatformCookie(reply: FastifyReply, config: Config, token: string): void {
  reply.setCookie(platformCookieName(config), token, {
    ...attributes(config),
    maxAge: PLATFORM_SESSION_TTL_MS / 1000,
  });
}

export function clearPlatformCookie(reply: FastifyReply, config: Config): void {
  reply.clearCookie(platformCookieName(config), attributes(config));
}
