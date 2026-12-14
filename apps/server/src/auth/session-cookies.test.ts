// The two session cookies of one origin (ADR 0027): names, paths and attributes.
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { clearPlatformCookie, platformCookieName, setPlatformCookie } from '../platform/cookies.js';
import {
  clearLegacySessionCookie,
  clearSessionCookie,
  sessionCookieName,
  setSessionCookie,
} from './cookies.js';

const SESSION = 'session-secret-session-secret-session-123';
const dev = loadConfig({ SESSION_SECRET: SESSION });
const prod = loadConfig({
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1:1/z',
  SESSION_SECRET: SESSION,
  PUBLIC_URL: 'https://display.example.org',
});

async function headersOf(act: (reply: import('fastify').FastifyReply) => void): Promise<string> {
  const app = Fastify();
  await app.register(cookie);
  app.get('/', async (_req, reply) => {
    act(reply);
    return reply.send('ok');
  });
  const res = await app.inject({ method: 'GET', url: '/' });
  await app.close();
  return ([] as string[]).concat(res.headers['set-cookie'] ?? []).join('\n');
}

describe('cookie names', () => {
  it('are different for the two sessions, in development and in production', () => {
    expect(sessionCookieName(dev)).toBe('medtablo_cabinet');
    expect(platformCookieName(dev)).toBe('medtablo_platform');
    expect(sessionCookieName(prod)).toBe('__Secure-medtablo_cabinet');
    expect(platformCookieName(prod)).toBe('__Secure-medtablo_platform');
    expect(sessionCookieName(prod)).not.toBe(platformCookieName(prod));
  });

  it('the retired name of the old cabinet cookie is never used', () => {
    for (const c of [dev, prod]) {
      expect(sessionCookieName(c)).not.toContain('medtablo_session');
      expect(platformCookieName(c)).not.toContain('medtablo_session');
    }
  });
});

describe('cabinet cookie', () => {
  it('production: __Secure- name, Path=/api, HttpOnly, Secure, SameSite=Strict, no Domain', async () => {
    const h = await headersOf((r) => setSessionCookie(r, prod, 'tok', 60));
    expect(h).toMatch(/^__Secure-medtablo_cabinet=tok;/);
    expect(h).toContain('Path=/api;');
    expect(h).toContain('HttpOnly');
    expect(h).toContain('Secure');
    expect(h).toContain('SameSite=Strict');
    expect(h).not.toMatch(/Domain=/i);
  });

  it('development: plain name (a __Secure- cookie would be refused over http), no Secure', async () => {
    const h = await headersOf((r) => setSessionCookie(r, dev, 'tok', 60));
    expect(h).toMatch(/^medtablo_cabinet=tok;/);
    expect(h).toContain('SameSite=Strict');
    expect(h).not.toContain('Secure');
  });

  it('is cleared with the same name and path', async () => {
    const h = await headersOf((r) => clearSessionCookie(r, prod));
    expect(h).toMatch(/^__Secure-medtablo_cabinet=;/);
    expect(h).toContain('Path=/api;');
    expect(h).toContain('Secure');
  });
});

describe('platform cookie', () => {
  it('production: __Secure- name, Path=/api/platform, HttpOnly, Secure, SameSite=Strict', async () => {
    const h = await headersOf((r) => setPlatformCookie(r, prod, 'tok'));
    expect(h).toMatch(/^__Secure-medtablo_platform=tok;/);
    expect(h).toContain('Path=/api/platform;');
    expect(h).toContain('HttpOnly');
    expect(h).toContain('Secure');
    expect(h).toContain('SameSite=Strict');
    expect(h).not.toMatch(/Domain=/i);
  });

  it('is cleared with the same name and path', async () => {
    const h = await headersOf((r) => clearPlatformCookie(r, prod));
    expect(h).toMatch(/^__Secure-medtablo_platform=;/);
    expect(h).toContain('Path=/api/platform;');
  });
});

describe('retired cookie', () => {
  it('is erased with its old Path=/ and never set again', async () => {
    const h = await headersOf((r) => clearLegacySessionCookie(r, prod));
    expect(h).toMatch(/^medtablo_session=;/);
    expect(h).toContain('Path=/;');
    expect(h).toMatch(/Expires=Thu, 01 Jan 1970/);
  });
});
