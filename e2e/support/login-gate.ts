// Both login routes (the cabinet and the platform) allow 10 attempts a minute per IP and the whole suite shares one address, so a
// run of fast specs that each sign in could trip the limit and fail on a "too many requests" page
// (seen as an unexplained first-run failure). Every sign-in calls `loginGate()` first: it keeps a
// shared log of sign-in times (one file per stack, specs run in one worker one after another) and
// waits until fewer than `BUDGET` of them fall into the last minute. 8 of 10 leaves a margin.
import { appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const WINDOW_MS = 60_000;
const BUDGET = 8;

function logFile(): string {
  const key = (process.env.E2E_ADMIN_URL ?? 'stack').replace(/\W+/g, '_');
  return path.join(tmpdir(), `medtablo-e2e-logins-${key}.log`);
}

function recent(now: number): number[] {
  try {
    return readFileSync(logFile(), 'utf8')
      .split('\n')
      .map(Number)
      .filter((t) => t > now - WINDOW_MS);
  } catch {
    return [];
  }
}

export async function loginGate(): Promise<void> {
  for (;;) {
    const now = Date.now();
    const times = recent(now);
    if (times.length < BUDGET) {
      appendFileSync(logFile(), `${now}\n`);
      return;
    }
    const oldest = Math.min(...times);
    await new Promise((r) => setTimeout(r, Math.max(250, oldest + WINDOW_MS - now + 100)));
  }
}
