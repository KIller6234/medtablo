import type { FastifyRequest } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildPlayerStateBody } from './player-state.js';
import { makeKit, type Kit } from './test-kit.js';

// 5.1a regression: the join window of the state cache (JOIN_WINDOW_MS) must NOT hand a build that
// read the database BEFORE a write's commit to a request that arrives AFTER the write settled
// (committed + second version bump): nothing notifies the boards again until the 30 s poll, so
// they would show pre-write data with the state's new validator for up to 30 s.
let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-join' });
}, 600_000);
const org = () => k.ids.org;
const wipe = async () => {
  await k.db.doctor.deleteMany({ where: { organizationId: org() } });
  await k.db.settings.deleteMany({ where: { organizationId: org() } });
};
beforeEach(async () => {
  await wipe();
  await k.reset();
  k.app.stateCache.clear();
});
afterAll(async () => {
  await wipe();
  await k.close();
});

const hours = ['08:00–14:00', '', '', '', ''];
const cabinets = (r: { json(): unknown }) =>
  (r.json() as { doctors: { cabinet: string }[] }).doctors.map((d) => d.cabinet);

/**
 * A write that is held between its early bump and its commit, and a build that read the database
 * in that gap but is still running (slow DB) when the write settles.
 */
async function slowBuildAcrossAWrite() {
  const floor = await k.floor(1);
  const doc = await k.db.doctor.create({
    data: {
      organizationId: org(),
      floorId: floor,
      spec: 'Терапевт',
      name: 'Один',
      cabinet: 'OLD',
      hours,
    },
  });
  const screen = await k.pairScreen('A', floor);
  k.app.changes.versions.bump(org()); // plain-db setup has no hook
  const identity = { organizationId: org(), floorId: floor };

  // 1. the write's statement ran inside its transaction: early bump (not committed yet)
  const writeReq = {} as FastifyRequest;
  k.app.changes.hooksFor(writeReq).onWrite(org());

  // 2. a build starts now and reads the PRE-commit data, then is slow to finish
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let readDone!: () => void;
  const read = new Promise<void>((r) => (readDone = r));
  const slow = k.app.stateCache.get(org(), floor, async () => {
    const preCommit = await buildPlayerStateBody(k.db, identity);
    readDone();
    await gate;
    return preCommit;
  });
  await read; // the read is certain to have happened before the commit (no timing guess)

  // 3. the write commits and settles (second bump, publish scheduled)
  await k.db.doctor.update({ where: { id: doc.id }, data: { cabinet: 'NEW' } });
  k.app.changes.settle(writeReq);
  return { floor, screen, slow, release };
}

describe('join window vs a settled write (ADR 0012)', () => {
  it('a request after the write settled never gets the body of a build that read pre-commit data', async () => {
    const { screen, slow, release } = await slowBuildAcrossAWrite();
    // The board refetches after the notification, while the old build is still running (it ends
    // 100 ms later; a request that joins it waits for that and gets its pre-commit body).
    setTimeout(release, 100);
    const res = await k.player('GET', '/api/player/state', { token: screen.token });
    expect(res.statusCode).toBe(200);
    expect(cabinets(res), 'the board got the state that predates the write').toEqual(['NEW']);
    await slow;
    // and it stays fresh afterwards (the stale build was not stored)
    const again = await k.player('GET', '/api/player/state', { token: screen.token });
    expect(cabinets(again)).toEqual(['NEW']);
    k.app.changes.publisher.flush();
  });

  it('an old build that finishes late is not stored for the new version', async () => {
    const { screen, slow, release } = await slowBuildAcrossAWrite();
    release();
    await slow;
    const res = await k.player('GET', '/api/player/state', { token: screen.token });
    expect(cabinets(res)).toEqual(['NEW']);
    k.app.changes.publisher.flush();
  });
});

describe('writes storm with polling screens', () => {
  it('after the last settle every screen converges within 1 s and never shows a pre-write body after settle + 500 ms', async () => {
    const floor = await k.floor(1);
    const doc = await k.db.doctor.create({
      data: {
        organizationId: org(),
        floorId: floor,
        spec: 'Т',
        name: 'Один',
        cabinet: 'W0',
        hours,
      },
    });
    const screens = [];
    for (let i = 0; i < 4; i++) screens.push(await k.pairScreen(`S${i}`, floor));
    k.app.changes.versions.bump(org());
    const log: { screen: number; start: number; cabinet: string }[] = [];
    let stop = false;
    const pollers = screens.map(async (s, i) => {
      while (!stop) {
        const start = performance.now();
        const r = await k.player('GET', '/api/player/state', { token: s.token, bumpFirst: false });
        if (r.statusCode === 200) log.push({ screen: i, start, cabinet: cabinets(r)[0]! });
        await new Promise((res) => setTimeout(res, 5 + i * 3));
      }
    });
    let lastSettle = 0;
    for (let n = 1; n <= 12; n++) {
      const r = await k.call('PATCH', `/api/doctors/${doc.id}`, 'admin', { cabinet: `W${n}` });
      expect(r.statusCode).toBe(200);
      lastSettle = performance.now();
      await new Promise((res) => setTimeout(res, n % 3 === 0 ? 0 : 7));
    }
    await new Promise((res) => setTimeout(res, 1300));
    stop = true;
    await Promise.all(pollers);
    k.app.changes.publisher.flush();
    const late = log.filter((e) => e.start >= lastSettle + 500);
    expect(late.length).toBeGreaterThan(10);
    expect(late.filter((e) => e.cabinet !== 'W12')).toEqual([]);
    for (let i = 0; i < screens.length; i++) {
      const converged = log.find((e) => e.screen === i && e.cabinet === 'W12');
      expect(converged, `screen ${i} never saw the final state`).toBeDefined();
      expect(converged!.start - lastSettle, `screen ${i} converged late`).toBeLessThan(1000);
    }
  }, 60_000);
});

describe('settledAt and the state cache share one clock', () => {
  it('the settle time recorded by the wired app is on the clock the cache stamps builds with (Date.now)', async () => {
    const writeReq = {} as FastifyRequest;
    k.app.changes.hooksFor(writeReq).onWrite(org());
    const before = Date.now();
    k.app.changes.settle(writeReq);
    const at = k.app.changes.settledAt(org());
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
    k.app.changes.publisher.flush();
  });

  it('a build that starts after the settle is joined by a later request during the next long write', async () => {
    const floor = await k.floor(1);
    const writeReq = {} as FastifyRequest;
    k.app.changes.hooksFor(writeReq).onWrite(org());
    k.app.changes.settle(writeReq); // last settle
    await new Promise((r) => setTimeout(r, 5));
    k.app.changes.versions.bump(org()); // the next write's early bump
    let builds = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const produce = async () => {
      builds++;
      await gate;
      return { organization: { name: 'x' }, doctors: [] };
    };
    const first = k.app.stateCache.get(org(), floor, produce);
    k.app.changes.versions.bump(org()); // still writing
    const second = k.app.stateCache.get(org(), floor, produce);
    release();
    await Promise.all([first, second]);
    expect(builds).toBe(1);
    k.app.changes.publisher.flush();
  });
});
