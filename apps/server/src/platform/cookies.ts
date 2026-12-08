import type { FastifyReply } from 'fastify';
import type { Config } from '../config.js';
import { PLATFORM_SESSION_TTL_MS } from './service.js';

export const PLATFORM_COOKIE = 'medtablo_platform_session';

const attributes = (config: Config) => ({
  httpOnly: true,
  secure: config.isProduction,
  sameSite: 'lax' as const,
  // Never sent to the client API.
  path: '/api/platform',
});

export function setPlatformCookie(reply: FastifyReply, config: Config, token: string): void {
  reply.setCookie(PLATFORM_COOKIE, token, {
    ...attributes(config),
    maxAge: PLATFORM_SESSION_TTL_MS / 1000,
  });
}

export function clearPlatformCookie(reply: FastifyReply, config: Config): void {
  reply.clearCookie(PLATFORM_COOKIE, attributes(config));
}
