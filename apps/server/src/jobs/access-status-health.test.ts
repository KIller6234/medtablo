// What /api/health reports about the daily status job: in-memory, stale after 26 hours.
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { healthRoutes } from '../routes/health.js';
import { createJobMonitor, STALE_AFTER_MS } from './access-status.js';

const HOUR = 3_600_000;

describe('job monitor', () => {
  it('is not stale right after the start, even without a run', () => {
    let now = 0;
    const m = createJobMonitor(true, () => now);
    expect(m.snapshot()).toEqual({
      enabled: true,
      lastRunAt: null,
      lastSuccessAt: null,
      stale: false,
    });
    now = STALE_AFTER_MS;
    expect(m.snapshot().stale).toBe(false);
    now = STALE_AFTER_MS + 1;
    expect(m.snapshot().stale).toBe(true);
  });

  it('a success resets the clock; a failed run does not', () => {
    let now = 0;
    const m = createJobMonitor(true, () => now);
    now = 10 * HOUR;
    m.record(true);
    now = 30 * HOUR;
    m.record(false);
    expect(m.snapshot()).toMatchObject({
      lastRunAt: new Date(30 * HOUR).toISOString(),
      lastSuccessAt: new Date(10 * HOUR).toISOString(),
      stale: false,
    });
    now = 10 * HOUR + STALE_AFTER_MS + 1;
    expect(m.snapshot().stale).toBe(true);
    m.record(true);
    expect(m.snapshot().stale).toBe(false);
  });

  it('a disabled job is never stale', () => {
    let now = 0;
    const m = createJobMonitor(false, () => now);
    now = 1000 * HOUR;
    expect(m.snapshot()).toMatchObject({ enabled: false, stale: false });
  });
});

describe('GET /api/health', () => {
  it('carries the job state, and nothing about it when none is given', async () => {
    const app = Fastify();
    await app.register(healthRoutes, {
      checkDb: async () => undefined,
      timeoutMs: 100,
      accessJob: () => ({ enabled: true, lastRunAt: null, lastSuccessAt: null, stale: true }),
    });
    const withJob = await app.inject({ method: 'GET', url: '/api/health' });
    expect(withJob.statusCode).toBe(200);
    expect(withJob.json().accessStatusJob).toEqual({
      enabled: true,
      lastRunAt: null,
      lastSuccessAt: null,
      stale: true,
    });
    const bare = Fastify();
    await bare.register(healthRoutes, { checkDb: async () => undefined, timeoutMs: 100 });
    expect(
      Object.keys((await bare.inject({ method: 'GET', url: '/api/health' })).json()).sort(),
    ).toEqual(['db', 'status', 'time']);
    await app.close();
    await bare.close();
  });
});
