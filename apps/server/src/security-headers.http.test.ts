import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createPrisma } from './db.js';
import { boardCsp, LOCKED_RESPONSE_CSP } from './security-headers.js';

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
  app.get('/other/_locked', async (_req, reply) =>
    reply.header('content-security-policy', LOCKED_RESPONSE_CSP).send('x'),
  );
  app.get('/other/_loose', async (_req, reply) =>
    reply.header('content-security-policy', "default-src 'none'; script-src *").send('x'),
  );
  for (const zoneUrl of ['/admin', '/organization', '/api/platform', '/widget', '/api/widget']) {
    app.get(`${zoneUrl}/_locked`, async (_req, reply) =>
      reply.header('content-security-policy', LOCKED_RESPONSE_CSP).send('x'),
    );
  }
  await app.ready();
}, 120_000);
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

const h = async (url: string) => (await app.inject({ method: 'GET', url })).headers;

describe('zone headers on the responses', () => {
  it('a route that locked its own response down keeps its stricter policy (the logo)', async () => {
    const x = await h('/other/_locked');
    expect(x['content-security-policy']).toBe(LOCKED_RESPONSE_CSP);
  });
  it.each(['/admin', '/organization', '/api/platform', '/widget', '/api/widget'])(
    'the locked policy of a downloaded file survives the zone hook in %s',
    async (zone) => {
      const x = await h(`${zone}/_locked`);
      expect(x['content-security-policy']).toBe(LOCKED_RESPONSE_CSP);
    },
  );
  it('a different policy that merely starts with default-src none is replaced by the board one', async () => {
    const x = await h('/other/_loose');
    expect(x['content-security-policy']).toBe(boardCsp());
  });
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
  it('other paths carry the board policy (one CSP, the same as nginx sends for the board)', async () => {
    for (const url of ['/other/_probe', '/api/health']) {
      expect((await h(url))['content-security-policy'], url).toBe(boardCsp());
    }
  });
});
