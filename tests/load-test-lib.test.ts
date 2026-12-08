// Pure parts of the load script (scripts/load-test.ts): above all the guard that keeps it from
// being pointed at a real server by accident.
import { describe, expect, it } from 'vitest';
import {
  assertLocalTarget,
  delivered,
  once,
  parseArgs,
  runUndo,
  serverDown,
  summarize,
  unexpectedCalls,
  unexpectedDrops,
  type Phase,
} from '../scripts/load/lib.js';

describe('load test target guard', () => {
  it('accepts loopback targets only', () => {
    for (const url of ['http://127.0.0.1:3000', 'http://localhost:3000', 'http://[::1]:3000'])
      expect(assertLocalTarget(url, false)).toBe(new URL(url).origin);
  });

  it('refuses anything else, look-alike names included', () => {
    for (const url of [
      'https://medtablo.com',
      'http://192.168.1.10:3000',
      'http://0.0.0.0:3000',
      'http://localhost.example.com',
      'http://127.0.0.1.example.com',
      'http://127.0.0.1@example.com',
    ])
      expect(() => assertLocalTarget(url, false), url).toThrow(/--allow-remote/);
  });

  it('allows a remote target only with the explicit override', () => {
    expect(assertLocalTarget('https://staging.example.com/x', true)).toBe(
      'https://staging.example.com',
    );
  });

  it('wants https for a remote target: the admin password goes there', () => {
    expect(() => assertLocalTarget('http://staging.example.com', true)).toThrow(/https/);
    expect(assertLocalTarget('http://127.0.0.1:3000', true)).toBe('http://127.0.0.1:3000');
  });

  it('refuses a non-http address even with the override', () => {
    expect(() => assertLocalTarget('file:///etc/passwd', true)).toThrow(/http/);
  });
});

describe('load test arguments', () => {
  it('has the defaults of task 9.1: 20 screens, a few minutes, an isolated stack', () => {
    expect(parseArgs([])).toEqual({
      screens: 20,
      durationSec: 180,
      outageSec: 5,
      target: null,
      allowRemote: false,
    });
  });

  it('reads the flags', () => {
    expect(parseArgs(['--screens=30', '--duration=60', '--outage=35'])).toMatchObject({
      screens: 30,
      durationSec: 60,
      outageSec: 35,
    });
  });

  it('applies the target guard and refuses unknown or malformed flags', () => {
    expect(() => parseArgs(['--target=https://medtablo.com'])).toThrow(/--allow-remote/);
    expect(parseArgs(['--target=http://localhost:3000']).target).toBe('http://localhost:3000');
    expect(() => parseArgs(['--screen=20'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--screens=0'])).toThrow(/--screens/);
  });
});

describe('summarize', () => {
  it('gives count, median, 95th percentile and maximum (nearest rank)', () => {
    const values = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect(summarize(values)).toEqual({ count: 100, p50: 50, p95: 95, max: 100 });
  });

  it('is empty-safe', () => {
    expect(summarize([])).toEqual({ count: 0, p50: 0, p95: 0, max: 0 });
  });
});

const QUIET: Phase[] = ['pairing', 'steady', 'after-restart', 'herd'];
const DOWN: Phase[] = ['restart', 'herd-restart'];
const call = (status: number, startedIn: Phase, endedIn: Phase = startedIn) => ({
  status,
  startedIn,
  endedIn,
});

describe('verdict: failed requests', () => {
  it('knows when the server is being restarted', () => {
    expect(DOWN.every(serverDown)).toBe(true);
    expect([...QUIET, 'teardown' as const].some(serverDown)).toBe(false);
  });

  it('accepts 2xx and 304 everywhere', () => {
    expect(unexpectedCalls([200, 201, 204, 304].map((s) => call(s, 'steady')))).toEqual([]);
  });

  it('expects a refused connection or a 503 of the closing server only during a restart', () => {
    expect(unexpectedCalls(DOWN.flatMap((p) => [call(0, p), call(503, p)]))).toEqual([]);
    const quiet = QUIET.flatMap((p) => [call(0, p), call(503, p)]);
    expect(unexpectedCalls(quiet)).toEqual(quiet);
  });

  it('counts a request that overlapped the restart at either end', () => {
    expect(
      unexpectedCalls([call(0, 'steady', 'restart'), call(503, 'restart', 'after-restart')]),
    ).toEqual([]);
  });

  it('never excuses another status, restart or not', () => {
    const bad = [429, 401, 500, 502].map((s) => call(s, 'restart'));
    expect(unexpectedCalls(bad)).toEqual(bad);
  });
});

describe('verdict: dropped sockets', () => {
  it('counts every close outside a restart and the teardown', () => {
    const phases: Phase[] = [...QUIET, ...DOWN, 'teardown'];
    expect(unexpectedDrops(phases.map((phase) => ({ phase }))).map((d) => d.phase)).toEqual(QUIET);
  });
});

describe('verdict: delivery of a change', () => {
  it('needs every screen concerned within the deadline', () => {
    expect(delivered(20, 20, 4999, 5000)).toBe(true);
    expect(delivered(20, 19, 100, 5000)).toBe(false);
    expect(delivered(20, 20, 5001, 5000)).toBe(false);
  });

  it('does not pass with no screen to deliver to', () => {
    expect(delivered(0, 0, 0, 5000)).toBe(false);
  });
});

describe('teardown helpers', () => {
  it('undoes in reverse order, goes on after a failure and reports it', async () => {
    const ran: string[] = [];
    const step = (what: string, fail = false) => ({
      what,
      run: async () => {
        ran.push(what);
        if (fail) throw new Error('429');
      },
    });
    const failed = await runUndo([step('screen'), step('edit', true), step('test alert')]);
    expect(ran).toEqual(['test alert', 'edit', 'screen']);
    expect(failed).toEqual(['edit: 429']);
  });

  it('runs the teardown once and gives every caller the same promise', async () => {
    let runs = 0;
    const teardown = once(async () => ++runs);
    const a = teardown();
    expect(teardown()).toBe(a);
    expect(await a).toBe(1);
    expect(runs).toBe(1);
  });
});
