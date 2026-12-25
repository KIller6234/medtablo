import { describe, expect, it } from 'vitest';
import {
  SCREEN_LIMITS,
  heartbeatSchema,
  pairCodeSchema,
  pairRequestSchema,
  pairStatusResponseSchema,
  screenPairSchema,
  screenPatchSchema,
} from './screen.js';

describe('constants', () => {
  it('match the product contract (30 s heartbeat, offline after 90 s, 10 min code, 200 screens)', () => {
    expect(SCREEN_LIMITS.heartbeatIntervalMs).toBe(30_000);
    expect(SCREEN_LIMITS.onlineWindowMs).toBe(90_000);
    expect(SCREEN_LIMITS.pairTtlMs).toBe(10 * 60_000);
    expect(SCREEN_LIMITS.perOrganization).toBe(200);
    expect(SCREEN_LIMITS.codeLength).toBe(6);
  });
});

describe('pairCodeSchema', () => {
  it.each(['000000', '123456', '999999'])('accepts %s', (c) =>
    expect(pairCodeSchema.safeParse(c).success).toBe(true),
  );
  it.each(['12345', '1234567', '12 456', 'abcdef', '１２３４５６', '12345\n', '', ' 123456'])(
    'rejects %j',
    (c) => expect(pairCodeSchema.safeParse(c).success).toBe(false),
  );
});

describe('pairRequestSchema', () => {
  it('accepts the hints and rejects extras, bad client and bad version', () => {
    expect(pairRequestSchema.safeParse({ client: 'browser', v: '1.2.3-rc+4' }).success).toBe(true);
    expect(pairRequestSchema.safeParse({ client: 'tv', v: '1' }).success).toBe(false);
    expect(pairRequestSchema.safeParse({ client: 'android', v: 'a b' }).success).toBe(false);
    expect(pairRequestSchema.safeParse({ client: 'android', v: 'x'.repeat(33) }).success).toBe(
      false,
    );
    expect(pairRequestSchema.safeParse({ client: 'android', v: '1', ip: '1.2.3.4' }).success).toBe(
      false,
    );
  });
});

describe('heartbeatSchema', () => {
  const ok = { v: '1.0.0', mode: 'schedule', client: 'browser' };
  it('accepts every mode and an optional stateAgeSec', () => {
    for (const mode of ['schedule', 'alert', 'clear', 'stale']) {
      expect(heartbeatSchema.safeParse({ ...ok, mode }).success).toBe(true);
    }
    expect(heartbeatSchema.safeParse({ ...ok, stateAgeSec: 86400 }).success).toBe(true);
  });
  it.each([
    [{ ...ok, mode: 'offline' }],
    [{ ...ok, v: 'bad\u0000v' }],
    [{ ...ok, v: '' }],
    [{ ...ok, stateAgeSec: -1 }],
    [{ ...ok, stateAgeSec: 86401 }],
    [{ ...ok, stateAgeSec: 1.5 }],
    [{ ...ok, extra: 1 }],
    [{ ...ok, client: 5 }],
    [{ mode: 'schedule', client: 'browser' }],
  ])('rejects %j', (body) => expect(heartbeatSchema.safeParse(body).success).toBe(false));
});

describe('pairStatusResponseSchema', () => {
  it('is a union of pending / paired / unknown', () => {
    const p = pairStatusResponseSchema;
    expect(
      p.safeParse({ status: 'pending', code: '123456', expiresAt: '2026-01-01T00:00:00Z' }).success,
    ).toBe(true);
    expect(
      p.safeParse({ status: 'paired', screen: { id: 'a', name: 'n', floorId: null } }).success,
    ).toBe(true);
    expect(p.safeParse({ status: 'unknown' }).success).toBe(true);
    expect(p.safeParse({ status: 'paired' }).success).toBe(false);
  });
});

describe('screenPairSchema / screenPatchSchema', () => {
  it('trims the name, allows floorId null, rejects extras and unsafe text', () => {
    expect(screenPairSchema.parse({ code: '123456', name: '  Каса ', floorId: null }).name).toBe(
      'Каса',
    );
    expect(screenPairSchema.safeParse({ code: '123456', name: '', floorId: null }).success).toBe(
      false,
    );
    expect(
      screenPairSchema.safeParse({ code: '123456', name: 'x'.repeat(81), floorId: null }).success,
    ).toBe(false);
    expect(screenPairSchema.safeParse({ code: '123456', name: 'a‮b', floorId: null }).success).toBe(
      false,
    );
    expect(
      screenPairSchema.safeParse({ code: '123456', name: 'n', floorId: null, organizationId: 'x' })
        .success,
    ).toBe(false);
    expect(screenPairSchema.safeParse({ code: '123456', name: 'n' }).success).toBe(false);
  });
  it('patch needs at least one known field', () => {
    expect(screenPatchSchema.safeParse({}).success).toBe(false);
    expect(screenPatchSchema.safeParse({ floorId: null }).success).toBe(true);
    expect(screenPatchSchema.safeParse({ name: 'n', tokenHash: 'x' }).success).toBe(false);
    expect(screenPatchSchema.safeParse({ lastSeenAt: '2026-01-01' }).success).toBe(false);
  });
});

describe('productOfTemplate (ADR 0056)', () => {
  it('names the product of each board and falls back to medical', async () => {
    const { productOfTemplate, SCREEN_TEMPLATES } = await import('./screen.js');
    for (const t of SCREEN_TEMPLATES) expect(productOfTemplate(t)).toBe(t);
    expect(productOfTemplate(undefined)).toBe('medical');
    expect(productOfTemplate('hospital2')).toBe('medical');
  });
  it('accepts the all-corpuses flag in the patch and the DTO', async () => {
    const { screenPatchSchema } = await import('./screen.js');
    expect(screenPatchSchema.safeParse({ eduAllBranches: true }).success).toBe(true);
    expect(screenPatchSchema.safeParse({ eduAllBranches: 'yes' }).success).toBe(false);
  });
});
