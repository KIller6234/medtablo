// deploy/backup.sh writes the success marker the server monitoring reads (R1.8a), with stub
// pg_dump/pg_restore: a daily run writes it, a predeploy run does not.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../deploy/backup.sh', import.meta.url));
let root: string;
let bin: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'medtablo-backup-test-'));
  bin = join(root, 'bin');
  execFileSync('mkdir', [bin]);
  writeFileSync(
    join(bin, 'pg_dump'),
    '#!/bin/bash\n[ -z "${FAIL_DUMP:-}" ] || exit 1\nfor a in "$@"; do case $a in --file=*) head -c 4096 /dev/zero > "${a#--file=}";; esac; done\n',
  );
  writeFileSync(
    join(bin, 'pg_restore'),
    '#!/bin/bash\n[ -z "${FAIL_RESTORE:-}" ] || exit 1\nexit 0\n',
  );
  chmodSync(join(bin, 'pg_dump'), 0o755);
  chmodSync(join(bin, 'pg_restore'), 0o755);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function run(kind: string, dir: string, extra: Record<string, string> = {}): void {
  execFileSync('bash', [script, kind], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      BACKUP_DIR: dir,
      DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/d',
      ENV_FILE: '/dev/null',
      APK_STORAGE_DIR: '',
      ...extra,
    },
    stdio: 'pipe',
  });
}

describe('backup.sh success marker', () => {
  it('a predeploy backup does not write the marker', () => {
    const dir = join(root, 'pre');
    run('predeploy', dir);
    expect(existsSync(join(dir, '.last-success'))).toBe(false);
  });

  it('a daily backup writes an owner-only marker with a UTC time and no temp file', () => {
    const dir = join(root, 'daily');
    run('daily', dir);
    const marker = join(dir, '.last-success');
    expect(readFileSync(marker, 'utf8').trim()).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(statSync(marker).mode & 0o777).toBe(0o600);
    expect(existsSync(`${marker}.tmp`)).toBe(false);
    expect(Math.abs(Date.now() - statSync(marker).mtimeMs)).toBeLessThan(60_000);
  });

  it('a prerestore backup does not write the marker', () => {
    const dir = join(root, 'prerestore');
    run('prerestore', dir);
    expect(existsSync(join(dir, '.last-success'))).toBe(false);
  });

  it.each([
    ['pg_dump fails', { FAIL_DUMP: '1' }],
    ['pg_restore --list fails', { FAIL_RESTORE: '1' }],
  ])('%s: an existing marker is not refreshed', (_name, env) => {
    const dir = join(root, `fail-${Object.keys(env)[0]}`);
    run('daily', dir);
    const marker = join(dir, '.last-success');
    const old = new Date(Date.now() - 48 * 3_600_000);
    utimesSync(marker, old, old);
    expect(() => run('daily', dir, env)).toThrow();
    expect(Math.abs(statSync(marker).mtimeMs - old.getTime())).toBeLessThan(2000);
  });
});
