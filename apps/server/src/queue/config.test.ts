// Safe defaults of the queue integration (security audit of 7.1-7.3): STRICT unless the operator
// explicitly opts into the local mode, never in production.
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { STRICT_POLICY } from './ssrf.js';

const base = { LOG_LEVEL: 'silent', CORS_ORIGINS: 'https://a.example' };
const prod = {
  ...base,
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://x:y@127.0.0.1/z',
  SESSION_SECRET: 's'.repeat(40),
  PUBLIC_URL: 'https://a.example',
};

describe('queue config', () => {
  it('is strict by default in EVERY environment, even NODE_ENV=development', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      const c = loadConfig({ ...(NODE_ENV === 'production' ? prod : base), NODE_ENV });
      expect(c.queueAllowLocal, NODE_ENV).toBe(false);
      expect(c.queueAllowedPorts, NODE_ENV).toEqual([443]);
      // no vault key derived from the session secret unless the local mode is on
      expect(c.queueKeySecret, NODE_ENV).toBeUndefined();
    }
  });
  it('QUEUE_ALLOW_LOCAL opens the local mode outside production only', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'development', QUEUE_ALLOW_LOCAL: 'true' });
    expect(c.queueAllowLocal).toBe(true);
    expect(c.queueAllowedPorts).toBeNull();
    expect(c.queueKeySecret).toBe(c.sessionSecret);
    expect(() => loadConfig({ ...prod, QUEUE_ALLOW_LOCAL: 'true' })).toThrow(/QUEUE_ALLOW_LOCAL/);
  });
  it('ports and secrets are validated', () => {
    expect(loadConfig({ ...prod, QUEUE_ALLOWED_PORTS: '443, 8443' }).queueAllowedPorts).toEqual([
      443, 8443,
    ]);
    expect(() => loadConfig({ ...prod, QUEUE_ALLOWED_PORTS: '443,abc' })).toThrow();
    expect(() => loadConfig({ ...prod, QUEUE_KEY_SECRET: 'short' })).toThrow(/QUEUE_KEY_SECRET/);
    expect(loadConfig({ ...prod, QUEUE_KEY_SECRET: 'k'.repeat(40) }).queueKeySecret).toBe(
      'k'.repeat(40),
    );
  });
  it('refuses the unreplaced placeholder of the install instruction', () => {
    const placeholder = '<long random value: openssl rand -hex 32>';
    for (const name of ['QUEUE_KEY_SECRET', 'QUEUE_KEY_SECRET_PREVIOUS']) {
      expect(() => loadConfig({ ...prod, [name]: placeholder }), name).toThrow(name);
      expect(() => loadConfig({ ...prod, [name]: `  ${placeholder}` }), name).toThrow(name);
    }
  });
});

describe('app wiring', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });
  it('without QUEUE_ALLOW_LOCAL: strict policy and NO dev mock, even with NODE_ENV=development', async () => {
    app = await buildApp({
      config: loadConfig({ ...base, NODE_ENV: 'development' }),
      checkDb: async () => {},
      queue: { autoStart: false },
    });
    expect(app.queuePolicy).toMatchObject({
      allowHttp: false,
      allowLoopback: false,
      allowedPorts: [443],
    });
    expect(app.queuePolicy.allowedPorts).toEqual(STRICT_POLICY.allowedPorts);
    expect(app.queueVault.available).toBe(false);
    expect((await app.inject('/api/dev/queue-mock')).statusCode).toBe(404);
  });
  it('with QUEUE_ALLOW_LOCAL: local policy and the mock', async () => {
    app = await buildApp({
      config: loadConfig({
        ...base,
        NODE_ENV: 'development',
        QUEUE_ALLOW_LOCAL: 'true',
        QUEUE_MOCK_KEY: 'mock-key-12345',
      }),
      checkDb: async () => {},
      queue: { autoStart: false },
    });
    expect(app.queuePolicy.allowLoopback).toBe(true);
    expect((await app.inject('/api/dev/queue-mock')).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          url: '/api/dev/queue-mock',
          headers: { authorization: 'Bearer mock-key-12345' },
        })
      ).statusCode,
    ).toBe(200);
  });
});
