import { describe, expect, it } from 'vitest';
import {
  REALTIME_CLOSE,
  REALTIME_MAX_CLIENT_BYTES,
  authMessageSchema,
  serverMessageSchema,
} from './realtime.js';

describe('realtime messages', () => {
  it('accepts `tick` (application keep-alive with the current version) and rejects bad ones', () => {
    expect(serverMessageSchema.safeParse({ type: 'tick', version: 9 }).success).toBe(true);
    expect(serverMessageSchema.safeParse({ type: 'tick' }).success).toBe(false);
    expect(serverMessageSchema.safeParse({ type: 'tick', version: -1 }).success).toBe(false);
    expect(serverMessageSchema.safeParse({ type: 'tick', version: 1.5 }).success).toBe(false);
  });

  it('accepts the three server messages and nothing else', () => {
    expect(serverMessageSchema.safeParse({ type: 'hello', v: 1, version: 5 }).success).toBe(true);
    expect(
      serverMessageSchema.safeParse({ type: 'changed', version: 1_700_000_000_001 }).success,
    ).toBe(true);
    expect(serverMessageSchema.safeParse({ type: 'revoked' }).success).toBe(true);
    expect(serverMessageSchema.safeParse({ type: 'hello', v: 2, version: 5 }).success).toBe(false);
    expect(serverMessageSchema.safeParse({ type: 'changed', version: -1 }).success).toBe(false);
    expect(serverMessageSchema.safeParse({ type: 'changed' }).success).toBe(false);
    expect(serverMessageSchema.safeParse({ type: 'other' }).success).toBe(false);
  });

  it('the auth message is strict: extra keys, missing or huge token are refused', () => {
    expect(authMessageSchema.safeParse({ type: 'auth', token: 'st_x' }).success).toBe(true);
    expect(authMessageSchema.safeParse({ type: 'auth', token: 'x', extra: 1 }).success).toBe(false);
    expect(authMessageSchema.safeParse({ type: 'auth' }).success).toBe(false);
    expect(authMessageSchema.safeParse({ type: 'auth', token: '' }).success).toBe(false);
    expect(authMessageSchema.safeParse({ type: 'auth', token: 'a'.repeat(257) }).success).toBe(
      false,
    );
    expect(authMessageSchema.safeParse({ type: 'ping', token: 'x' }).success).toBe(false);
  });

  it('close codes are in the ranges a WebSocket may send', () => {
    for (const c of Object.values(REALTIME_CLOSE)) {
      expect((c >= 4000 && c <= 4999) || [1001, 1008, 1009, 1011, 1013].includes(c)).toBe(true);
    }
    expect(REALTIME_MAX_CLIENT_BYTES).toBe(1024);
  });
});
