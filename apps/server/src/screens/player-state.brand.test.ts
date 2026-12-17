// The brand colour of the clinic reaches the board header; a change is visible without a restart.
import { playerStateSchema } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './test-kit.js';

let k: Kit;
beforeAll(async () => {
  k = await makeKit({ prefix: 'scr-brand' });
}, 600_000);
afterAll(async () => {
  await k.close();
});

const setColor = (brandColor: string | null) =>
  k.db.organization.update({ where: { id: k.ids.org }, data: { brandColor } });

describe('brand colour in the player state', () => {
  it('is carried only when it is a #rrggbb value', async () => {
    await k.reset();
    const { token } = await k.pairScreen();
    const read = async () => {
      const r = await k.player('GET', '/api/player/state', { token, bumpFirst: true });
      expect(r.statusCode).toBe(200);
      return playerStateSchema.parse(r.json()).organization;
    };
    expect(await read()).not.toHaveProperty('brandColor');
    await setColor('#fab507');
    expect((await read()).brandColor).toBe('#fab507');
    await setColor(null);
    expect(await read()).not.toHaveProperty('brandColor');
  });

  it('bumps the state version when the clinic owner saves the colour', async () => {
    await k.db.user.updateMany({
      where: { organizationId: k.ids.org, login: 'scr-brand-admin' },
      data: { role: 'owner' },
    });
    const version = k.app.changes.versions.get(k.ids.org);
    const res = await k.call('PUT', '/api/organization/branding', 'admin', {
      displayName: null,
      brandColor: '#123456',
    });
    expect(res.statusCode).toBe(200);
    expect(k.app.changes.versions.get(k.ids.org)).toBeGreaterThan(version);
  });
});

describe('the schema of the state', () => {
  const brand = playerStateSchema.shape.organization.shape.brandColor;

  it('keeps #rrggbb and drops anything else', () => {
    expect(brand.parse('#A1b2C3')).toBe('#A1b2C3');
    for (const bad of ['red', '#fff', '#12345g', '#1234567', 'url(x)', '', 5, null]) {
      expect(brand.parse(bad)).toBeUndefined();
    }
  });

  it('cannot even be stored: the database refuses it', async () => {
    await expect(setColor('red')).rejects.toThrow();
  });
});
