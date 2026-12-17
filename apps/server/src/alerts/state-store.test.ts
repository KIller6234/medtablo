// R2.2: the Prisma store of the alert state, against the test database.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPrisma, type PrismaClient } from '../db.js';
import type { StoredAlertState } from './state-keeper.js';
import { createPrismaAlertStateStore } from './state-store.js';

let db: PrismaClient;
const T = Date.UTC(2026, 11, 17, 10, 0, 0);
const row = (over: Partial<StoredAlertState> = {}): StoredAlertState => ({
  regionId: '22',
  status: 'R',
  startedAt: T - 60_000,
  startedSource: 'provider',
  lastConfirmedAt: T,
  ...over,
});

beforeAll(() => {
  db = createPrisma(undefined, { poolMax: 3, maxWaitMs: 10_000 });
});
afterAll(async () => {
  await db.alertState.deleteMany();
  await db.$disconnect();
});
beforeEach(async () => {
  await db.alertState.deleteMany();
});

describe('createPrismaAlertStateStore', () => {
  it('saves, loads (times as epoch ms) and updates a row in place', async () => {
    const s = createPrismaAlertStateStore(db);
    await s.save([row(), row({ regionId: '27', status: 'Y', startedSource: 'detected' })]);
    expect((await s.load()).sort((a, b) => a.regionId.localeCompare(b.regionId))).toEqual([
      row(),
      row({ regionId: '27', status: 'Y', startedSource: 'detected' }),
    ]);
    await s.save([row({ status: 'P', lastConfirmedAt: T + 120_000 })]);
    expect(await db.alertState.count()).toBe(2);
    expect((await s.load()).find((r) => r.regionId === '22')).toMatchObject({
      status: 'P',
      lastConfirmedAt: T + 120_000,
    });
  });

  it('removes by region id and ignores an unknown one', async () => {
    const s = createPrismaAlertStateStore(db);
    await s.save([row(), row({ regionId: '27' })]);
    await s.remove(['22', 'nope']);
    expect((await s.load()).map((r) => r.regionId)).toEqual(['27']);
    await s.remove([]);
    expect(await db.alertState.count()).toBe(1);
  });

  it('an empty save does nothing', async () => {
    const s = createPrismaAlertStateStore(db);
    await s.save([]);
    expect(await s.load()).toEqual([]);
  });

  it('a row the database refuses (bad status) rejects the whole batch: nothing half-written', async () => {
    const s = createPrismaAlertStateStore(db);
    await expect(s.save([row(), row({ regionId: '27', status: 'N' as never })])).rejects.toThrow();
    expect(await db.alertState.count()).toBe(0);
  });
});
