import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPrisma } from './db.js';

const db = createPrisma();
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    db,
    checkDb: async () => {},
  });
  app.get('/admin/_probe', async () => ({ ok: true }));
  app.get('/organization/_probe', async () => ({ ok: true }));
  app.get('/other/_probe', async () => ({ ok: true }));
  await app.ready();
}, 120_000);
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

const h = async (url: string) => (await app.inject({ method: 'GET', url })).headers;

describe('zone headers on the responses', () => {
  it('superadmin zone and platform API: noindex, own CSP', async () => {
    for (const url of ['/admin/_probe', '/api/platform/auth/me']) {
      const x = await h(url);
      expect(x['x-robots-tag'], url).toBe('noindex, nofollow, noarchive');
      expect(String(x['content-security-policy']), url).toContain("frame-ancestors 'none'");
    }
  });
  it('cabinet zone: noindex and own CSP', async () => {
    const x = await h('/organization/_probe');
    expect(x['x-robots-tag']).toBe('noindex, nofollow, noarchive');
    expect(String(x['content-security-policy'])).toContain("default-src 'self'");
  });
  it('other paths are not marked noindex (the board stays as it was)', async () => {
    expect((await h('/other/_probe'))['x-robots-tag']).toBeUndefined();
  });
});
