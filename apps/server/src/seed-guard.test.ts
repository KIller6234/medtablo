// db:seed refuses production (R1.5): before any database access, with a non-zero exit code.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertSeedAllowed, assertSeedTargetEmpty, SeedRefusal } from './seed-guard.js';

describe('assertSeedAllowed', () => {
  it('refuses production in any spelling', () => {
    for (const v of ['production', 'Production', ' PRODUCTION ']) {
      expect(() => assertSeedAllowed({ NODE_ENV: v })).toThrow(SeedRefusal);
    }
  });
  it('allows development, test and an unset NODE_ENV', () => {
    for (const env of [{ NODE_ENV: 'development' }, { NODE_ENV: 'test' }, {}]) {
      expect(() => assertSeedAllowed(env)).not.toThrow();
    }
  });
});

describe('seed-cli', () => {
  it('exits non-zero in production and never reaches the database', () => {
    const cli = path.join(import.meta.dirname, 'seed-cli.ts');
    const out = spawnSync(process.execPath, ['--import', 'tsx', cli], {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        // Unreachable on purpose: a connection attempt would fail differently and slowly.
        DATABASE_URL: 'postgresql://nobody:x@127.0.0.1:1/none',
      },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(out.status).toBe(4);
    expect(out.stderr).toMatch(/NODE_ENV=production/);
    expect(out.stdout).not.toContain('seed: done');
  });
});

describe('assertSeedTargetEmpty', () => {
  const dbWith = (n: number) => ({ organization: { count: async () => n } });
  it('passes on an empty database and refuses one that already has an organization', async () => {
    await expect(assertSeedTargetEmpty(dbWith(0), {}, [])).resolves.toBeUndefined();
    await expect(assertSeedTargetEmpty(dbWith(1), {}, [])).rejects.toBeInstanceOf(SeedRefusal);
  });
  it('--force-dev or SEED_ALLOW=1 lets a non-empty development database through', async () => {
    await expect(assertSeedTargetEmpty(dbWith(3), {}, ['--force-dev'])).resolves.toBeUndefined();
    await expect(
      assertSeedTargetEmpty(dbWith(3), { SEED_ALLOW: '1' }, []),
    ).resolves.toBeUndefined();
    await expect(assertSeedTargetEmpty(dbWith(3), { SEED_ALLOW: '0' }, [])).rejects.toBeInstanceOf(
      SeedRefusal,
    );
  });
  it('ignores the override in production', async () => {
    const env = { NODE_ENV: 'production', SEED_ALLOW: '1' };
    await expect(assertSeedTargetEmpty(dbWith(3), env, ['--force-dev'])).rejects.toBeInstanceOf(
      SeedRefusal,
    );
  });
});
