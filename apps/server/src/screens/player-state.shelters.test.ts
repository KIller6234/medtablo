import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'shlt' });
}, 600_000);
beforeEach(async () => {
  await k.reset();
});
afterAll(async () => {
  await k.close();
});

const read = async (token: string) =>
  playerStateSchema.parse((await k.player('GET', '/api/player/state', { token })).json());

describe('shelters of all floors for an all-floors screen (R1.7)', () => {
  it('lists every floor in number order, an empty address stays empty; a floor screen gets none', async () => {
    const f2 = await k.db.floor.create({
      data: { organizationId: k.ids.org, number: 2, shelter: 'Підвал корпусу Б' },
    });
    await k.db.floor.create({ data: { organizationId: k.ids.org, number: 1, shelter: '' } });
    await k.db.floor.create({
      data: {
        organizationId: k.ids.other,
        number: 1,
        shelter: 'ЧУЖЕ',
      },
    });
    const all = await k.pairScreen('Усі', null);
    const own = await k.pairScreen('Другий', f2.id);
    const s = await read(all.token);
    expect(s.shelters).toEqual([
      { number: 1, shelter: '' },
      { number: 2, shelter: 'Підвал корпусу Б' },
    ]);
    expect(JSON.stringify(s)).not.toContain('ЧУЖЕ');
    const o = await read(own.token);
    expect(o.shelters).toBeUndefined();
    expect(o.floor?.shelter).toBe('Підвал корпусу Б');
  });

  it('goes by ascending floor number, negatives first, whatever the creation order', async () => {
    for (const number of [3, 0, 2, -1, 1])
      await k.db.floor.create({
        data: {
          organizationId: k.ids.org,
          number,
          name: number === -1 ? 'Паркінг' : '',
          shelter: `S${number}`,
        },
      });
    const all = await k.pairScreen('Усі', null);
    const s = await read(all.token);
    expect(s.shelters!.map((x) => x.number)).toEqual([-1, 0, 1, 2, 3]);
    expect(s.shelters![0]).toMatchObject({ name: 'Паркінг', shelter: 'S-1' });
  });

  it('no floors = no key', async () => {
    const all = await k.pairScreen('Усі', null);
    expect((await read(all.token)).shelters).toBeUndefined();
  });
});
