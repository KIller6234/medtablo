// Pure parts of the load script (tested in tests/load-test-lib.test.ts).

export interface Args {
  screens: number;
  durationSec: number;
  /** How long the server stays down in the restart phase. */
  outageSec: number;
  /** An already running instance; null = the script starts its own isolated one. */
  target: string | null;
  allowRemote: boolean;
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** The origin of `url`; throws for a non-loopback host unless the override was given. */
export function assertLocalTarget(url: string, allowRemote: boolean): string {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:')
    throw new Error(`target must be an http(s) address, got "${u.protocol}"`);
  // `hostname` is the real host: userinfo and path tricks do not reach it.
  if (!allowRemote && !LOOPBACK.test(u.hostname))
    throw new Error(
      `refusing a non-local target "${u.hostname}": this script creates screens and test alerts. ` +
        'Pass --allow-remote only for a server you may load.',
    );
  if (u.protocol === 'http:' && !LOOPBACK.test(u.hostname))
    throw new Error(`a remote target must use https: the admin password is sent to it`);
  return u.origin;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = {
    screens: 20,
    durationSec: 180,
    outageSec: 5,
    target: null,
    allowRemote: argv.includes('--allow-remote'),
  };
  const int = (flag: string, v: string, min: number, max: number) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max)
      throw new Error(`${flag} must be a whole number from ${min} to ${max}`);
    return n;
  };
  for (const a of argv) {
    const [flag, value = ''] = a.split(/=(.*)/s);
    if (a === '--allow-remote') continue;
    else if (flag === '--screens') args.screens = int(flag, value, 1, 200);
    else if (flag === '--duration') args.durationSec = int(flag, value, 10, 3600);
    else if (flag === '--outage') args.outageSec = int(flag, value, 0, 300);
    else if (flag === '--target') args.target = assertLocalTarget(value, args.allowRemote);
    else throw new Error(`unknown argument "${a}"`);
  }
  return args;
}

export interface Summary {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

/** Nearest-rank percentiles, rounded to whole units. */
export function summarize(values: number[]): Summary {
  const s = [...values].sort((a, b) => a - b);
  const at = (q: number) => Math.round(s[Math.max(0, Math.ceil(q * s.length) - 1)] ?? 0);
  return { count: s.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}

/**
 * Where in the run something happened. `restart` lasts from the stop of the server until every board
 * is back; `herd-restart` only while the stopped boards wait for the new server (they then connect
 * in `herd`, to a server that is up). Every other phase is quiet.
 */
export type Phase =
  'pairing' | 'steady' | 'restart' | 'after-restart' | 'herd-restart' | 'herd' | 'teardown';

export const serverDown = (p: Phase): boolean => p === 'restart' || p === 'herd-restart';

export interface CallRecord {
  /** 0 = no answer. */
  status: number;
  startedIn: Phase;
  endedIn: Phase;
}

/**
 * Requests that fail the run. While the server restarts, a refused connection (0) and the 503 that
 * a closing Fastify gives on a kept-alive connection are expected; nothing else ever is.
 */
export function unexpectedCalls<T extends CallRecord>(calls: T[]): T[] {
  return calls.filter(
    (c) =>
      !(c.status === 304 || (c.status >= 200 && c.status < 300)) &&
      !((c.status === 0 || c.status === 503) && [c.startedIn, c.endedIn].some(serverDown)),
  );
}

/** Socket closes that fail the run: the teardown closes everything itself. */
export function unexpectedDrops<T extends { phase: Phase }>(drops: T[]): T[] {
  return drops.filter((d) => !serverDown(d.phase) && d.phase !== 'teardown');
}

/** A change passes only if there was somebody to receive it and all of them did in time. */
export function delivered(
  expected: number,
  got: number,
  maxMs: number,
  deadlineMs: number,
): boolean {
  return expected > 0 && got === expected && maxMs <= deadlineMs;
}

/** Runs the undo steps last-first, all of them; returns what could not be undone. */
export async function runUndo(
  steps: { what: string; run: () => Promise<unknown> }[],
): Promise<string[]> {
  const failed: string[] = [];
  for (const step of [...steps].reverse()) {
    try {
      await step.run();
    } catch (err) {
      failed.push(`${step.what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return failed;
}

/** `fn` runs on the first call only; every call gets that one promise. */
export function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null;
  return () => (running ??= fn());
}
