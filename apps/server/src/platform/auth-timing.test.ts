// Sign-in must not tell which emails are platform staff by the time it takes (audit P1).
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as passwords from '../auth/passwords.js';
import { makePlatformKit, PASSWORD, type PlatformKit, type TestUser } from './test-kit.js';

vi.mock('../auth/passwords.js', async (original) => {
  const real = await original<typeof import('../auth/passwords.js')>();
  return { ...real, verifyPassword: vi.fn(real.verifyPassword) };
});

const FLOOR = 400;
/** Timers may fire a millisecond early. */
const SLACK = 5;
const verify = vi.mocked(passwords.verifyPassword);
let k: PlatformKit;
let counted: TestUser;
let timed: TestUser;

beforeAll(async () => {
  k = await makePlatformKit({
    prefix: 'ptime',
    app: { platform: { minFailureMs: FLOOR } },
  });
  counted = await k.user('counted');
  timed = await k.user('timed');
}, 600_000);

afterAll(async () => {
  await k.close();
});

async function attempts(email: string) {
  const out: { status: number; verifications: number; ms: number }[] = [];
  for (let i = 0; i < 6; i += 1) {
    verify.mockClear();
    const started = performance.now();
    const res = await k.login({ email, password: 'wrong', code: '000000' });
    out.push({
      status: res.statusCode,
      verifications: verify.mock.calls.length,
      ms: performance.now() - started,
    });
  }
  return out;
}

describe('an unknown email and a real account', () => {
  it('spend the password time on the same attempts, the locking one included', async () => {
    const shape = async (email: string) =>
      (await attempts(email)).map((a) => [a.status, a.verifications]);
    const expected = [
      [401, 1],
      [401, 1],
      [401, 1],
      [401, 1],
      [423, 1],
      [423, 0],
    ];
    expect(await shape(counted.email)).toEqual(expected);
    expect(await shape(k.email('ghost-counted'))).toEqual(expected);
  });

  it('never answer a refusal before the common minimum time', async () => {
    for (const email of [timed.email, k.email('ghost-timed')]) {
      for (const a of await attempts(email)) expect(a.ms).toBeGreaterThanOrEqual(FLOOR - SLACK);
    }
  });

  it('a successful sign-in is not delayed by it', async () => {
    const user = await k.user('quick');
    const started = performance.now();
    const res = await k.login({ email: user.email, password: PASSWORD, code: k.code(user) });
    expect(res.statusCode).toBe(200);
    expect(performance.now() - started).toBeLessThan(FLOOR);
  });
});
