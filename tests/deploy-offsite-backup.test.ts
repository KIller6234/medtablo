// deploy/offsite-backup.sh with stub ssh/rsync/age/gpg in PATH (no network, no real Storage Box):
// dry-run copies nothing, success writes the marker, failures do not, the env file permissions are enforced,
// parallel runs are blocked, no secret reaches stdout/stderr.
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../deploy/offsite-backup.sh', import.meta.url));
const SECRET = 'age1sentinelrecipientvalue0123456789';
const USER = 'u123456sentinel';

let root: string;
let bin: string;
let backup: string;
let remote: string;
let envFile: string;
let keyFile: string;

function stub(name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'medtablo-offsite-test-'));
  bin = join(root, 'bin');
  mkdirSync(bin);
  // ssh: logs its arguments, runs the remote command locally inside the fake box ($FAKE_REMOTE).
  stub(
    'ssh',
    `echo "ssh $*" >> "\${CALL_LOG:-/dev/null}"
if [ -n "\${FAIL_SSH:-}" ]; then echo "ssh: connect to host u123456.your-storagebox.de port 23 as u123456sentinel: refused" >&2; exit 255; fi
cmd="\${@: -1}"
cd "$FAKE_REMOTE"
out="$(bash -c "$cmd")" || exit $?
if [ -n "\${FAIL_REMOTE_SUM:-}" ] && [[ "$cmd" == sha256sum* ]]; then out="deadbeef  x"; fi
[ -z "$out" ] || printf '%s\\n' "$out"`,
  );
  // rsync: logs its arguments, copies the sources into the fake box; the last argument is user@host:dir/.
  stub(
    'rsync',
    `echo "rsync $*" >> "\${CALL_LOG:-/dev/null}"
if [ -n "\${FAIL_RSYNC:-}" ]; then echo "rsync: failed for u123456sentinel@u123456.your-storagebox.de" >&2; exit 23; fi
args=()
for a in "$@"; do
  case "$a" in --) ;; -*) ;; *) args+=("$a") ;; esac
done
dest="\${args[-1]#*:}"
unset 'args[-1]'
mkdir -p "$FAKE_REMOTE/$dest"
for s in "\${args[@]}"; do cp "$s" "$FAKE_REMOTE/$dest/"; done`,
  );
  // age / gpg: a REAL (symmetric, test-only) encryption, so the box never sees the plain bytes.
  const enc = `out=""; in=""; prev=""
for a in "$@"; do
  [ "$prev" = "--output" ] && out="$a"
  prev="$a"; in="$a"
done
openssl enc -aes-256-cbc -pbkdf2 -pass pass:stub -in "$in" -out "$out"`;
  stub('age', `[ -z "\${FAIL_AGE:-}" ] || exit 1\n${enc}`);
  stub('gpg', enc);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function writeEnv(extra = '', mode = 0o600): void {
  writeFileSync(
    envFile,
    [
      'OFFSITE_HOST=u123456.your-storagebox.de',
      `OFFSITE_USER=${USER}`,
      'OFFSITE_PATH=medtablo',
      `OFFSITE_SSH_KEY=${keyFile}`,
      `OFFSITE_AGE_RECIPIENT=${SECRET}`,
      'OFFSITE_KEEP=3',
      extra,
    ].join('\n'),
  );
  chmodSync(envFile, mode);
}

function writeRaw(text: string, mode = 0o600): void {
  writeFileSync(envFile, text);
  chmodSync(envFile, mode);
}
const baseEnv = (): Record<string, string> => ({
  OFFSITE_HOST: 'u123456.your-storagebox.de',
  OFFSITE_USER: USER,
  OFFSITE_PATH: 'medtablo',
  OFFSITE_SSH_KEY: keyFile,
  OFFSITE_AGE_RECIPIENT: SECRET,
  OFFSITE_KEEP: '3',
});
function writeWith(over: Record<string, string>): void {
  const merged = { ...baseEnv(), ...over };
  writeRaw(
    Object.entries(merged)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
  );
}
function seedRemote(names: string[]): void {
  mkdirSync(join(remote, 'medtablo'), { recursive: true });
  for (const n of names) writeFileSync(join(remote, 'medtablo', n), 'old');
}

function addDump(stamp: string, kind: 'dump' | 'apk' = 'dump'): void {
  const name = kind === 'dump' ? `medtablo-daily-${stamp}.dump` : `apk-daily-${stamp}.tar`;
  writeFileSync(join(backup, name), `data-${stamp}`);
  spawnSync('sh', ['-c', `sha256sum ${name} > ${name}.sha256`], { cwd: backup });
}

beforeEach(() => {
  const dir = mkdtempSync(join(root, 'case-'));
  backup = join(dir, 'backup');
  remote = join(dir, 'remote');
  envFile = join(dir, 'offsite.env');
  keyFile = join(dir, 'id_key');
  mkdirSync(backup, { mode: 0o700 });
  mkdirSync(remote);
  writeFileSync(keyFile, 'not-a-real-key');
  chmodSync(keyFile, 0o600);
  writeEnv();
  addDump('20261215-031500');
});

function run(args: string[] = [], extra: Record<string, string> = {}) {
  return spawnSync('bash', [script, ...args], {
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      BACKUP_DIR: backup,
      OFFSITE_ENV_FILE: envFile,
      FAKE_REMOTE: remote,
      ...extra,
    },
    encoding: 'utf8',
  });
}
const remoteFiles = (): string[] =>
  existsSync(join(remote, 'medtablo')) ? readdirSync(join(remote, 'medtablo')).sort() : [];
const marker = (): string => join(backup, '.offsite-last-success');

describe('offsite-backup.sh', () => {
  it('dry-run copies nothing and writes no marker', () => {
    const r = run(['--dry-run']);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('dry-run');
    expect(r.stdout).toContain('medtablo-daily-20261215-031500.dump');
    expect(remoteFiles()).toEqual([]);
    expect(existsSync(marker())).toBe(false);
  });

  it('success: encrypted copy and checksum on the box, owner-only marker, no temp leftovers', () => {
    addDump('20261215-031500', 'apk');
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(remoteFiles()).toEqual([
      'apk-daily-20261215-031500.tar.age',
      'apk-daily-20261215-031500.tar.age.sha256',
      'medtablo-daily-20261215-031500.dump.age',
      'medtablo-daily-20261215-031500.dump.age.sha256',
    ]);
    // The box never gets the plain dump: stored bytes are really encrypted and decrypt back to the original.
    const stored = join(remote, 'medtablo', 'medtablo-daily-20261215-031500.dump.age');
    expect(readFileSync(stored).includes('data-20261215')).toBe(false);
    const back = spawnSync(
      'openssl',
      ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-pass', 'pass:stub', '-in', stored],
      { encoding: 'utf8' },
    );
    expect(back.stdout).toBe('data-20261215-031500');
    expect(readFileSync(marker(), 'utf8').trim()).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ medtablo-daily-20261215-031500\.dump \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/,
    );
    expect(statSync(marker()).mode & 0o777).toBe(0o600);
    expect(existsSync(`${marker()}.tmp`)).toBe(false);
    expect(readdirSync(backup).filter((n) => n.startsWith('.offsite-tmp'))).toEqual([]);
  });

  it('works with gpg encryption', () => {
    writeEnv(`OFFSITE_ENCRYPTION=gpg\nOFFSITE_GPG_RECIPIENT=${'AB12'.repeat(10)}`);
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(remoteFiles()).toContain('medtablo-daily-20261215-031500.dump.gpg');
  });

  it('rotates on the box: keeps the newest OFFSITE_KEEP copies', () => {
    // Only the newest local dump is sent, so replace the local dump before each run.
    for (const s of ['20261201-031500', '20261202-031500', '20261203-031500', '20261204-031500']) {
      for (const n of readdirSync(backup)) rmSync(join(backup, n), { force: true });
      addDump(s);
      expect(run().status).toBe(0);
    }
    const dumps = remoteFiles().filter((n) => n.endsWith('.dump.age'));
    expect(dumps).toEqual([
      'medtablo-daily-20261202-031500.dump.age',
      'medtablo-daily-20261203-031500.dump.age',
      'medtablo-daily-20261204-031500.dump.age',
    ]);
    expect(remoteFiles().filter((n) => n.endsWith('.sha256'))).toHaveLength(3);
  });

  it('rsync failure: exit code is not 0 and the marker is not written or refreshed', () => {
    const r = run([], { FAIL_RSYNC: '1' });
    expect(r.status).not.toBe(0);
    expect(existsSync(marker())).toBe(false);
    expect(run().status).toBe(0);
    const before = readFileSync(marker(), 'utf8');
    expect(run([], { FAIL_RSYNC: '1' }).status).not.toBe(0);
    expect(readFileSync(marker(), 'utf8')).toBe(before);
  });

  it('unreachable box (ssh fails): non-zero, no marker', () => {
    expect(run([], { FAIL_SSH: '1' }).status).not.toBe(0);
    expect(existsSync(marker())).toBe(false);
  });

  it('remote checksum mismatch: non-zero, no marker', () => {
    const r = run([], { FAIL_REMOTE_SUM: '1' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('sha256');
    expect(existsSync(marker())).toBe(false);
  });

  it('encryption failure: nothing is uploaded, no marker', () => {
    expect(run([], { FAIL_AGE: '1' }).status).not.toBe(0);
    expect(remoteFiles()).toEqual([]);
    expect(existsSync(marker())).toBe(false);
  });

  it('a corrupted local dump is not sent', () => {
    writeFileSync(join(backup, 'medtablo-daily-20261215-031500.dump'), 'tampered');
    const r = run();
    expect(r.status).not.toBe(0);
    expect(remoteFiles()).toEqual([]);
  });

  it.each([0o644, 0o640, 0o660, 0o604])('refuses to start when the env file mode is %o', (mode) => {
    writeEnv('', mode);
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('chmod 600');
    expect(remoteFiles()).toEqual([]);
    expect(existsSync(marker())).toBe(false);
  });

  it('refuses a missing env file with a clear message', () => {
    rmSync(envFile);
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('немає файлу налаштувань');
  });

  it('refuses when a required setting is missing', () => {
    writeFileSync(envFile, 'OFFSITE_HOST=u1.your-storagebox.de\n');
    chmodSync(envFile, 0o600);
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('OFFSITE_USER');
  });

  it('a parallel run is blocked while the lock is held', async () => {
    const ready = join(backup, 'lock-ready');
    const holder = spawn('bash', [
      '-c',
      `exec 9>"${backup}/.offsite.lock"; flock -n 9 && touch "${ready}"; sleep 20`,
    ]);
    try {
      for (let i = 0; i < 100 && !existsSync(ready); i++)
        await new Promise((res) => setTimeout(res, 50));
      expect(existsSync(ready)).toBe(true);
      const r = run();
      expect(r.status).not.toBe(0);
      expect(r.stderr).toContain('уже виконується');
      expect(existsSync(marker())).toBe(false);
    } finally {
      holder.kill();
    }
  });

  it('no env value reaches stdout or stderr (success, failure, dry-run)', () => {
    const outputs = [run(['--dry-run']), run(), run([], { FAIL_RSYNC: '1' })];
    for (const r of outputs) {
      const all = `${r.stdout}${r.stderr}`;
      expect(all).not.toContain(SECRET);
      expect(all).not.toContain(USER);
      expect(all).not.toContain('your-storagebox.de');
      expect(all).not.toContain(keyFile);
    }
  });
});

describe('offsite-backup.sh hardening', () => {
  it('remote checksum mismatch leaves ALL older copies on the box (no rotation)', () => {
    const old = ['20261201', '20261202', '20261203', '20261204'].flatMap((d) => [
      `medtablo-daily-${d}-031500.dump.age`,
      `medtablo-daily-${d}-031500.dump.age.sha256`,
    ]);
    seedRemote(old);
    expect(run([], { FAIL_REMOTE_SUM: '1' }).status).not.toBe(0);
    for (const n of old) expect(existsSync(join(remote, 'medtablo', n))).toBe(true);
  });

  it('env parser: quotes, CRLF, BOM, duplicates win last; $(...), export and foreign keys are not executed', () => {
    const pwned = join(root, 'pwned');
    const e = baseEnv();
    writeRaw(
      `\uFEFF# comment\r\nOFFSITE_HOST="${e.OFFSITE_HOST}"\r\nOFFSITE_USER='${USER}'\r\nOFFSITE_PATH=wrong\r\n` +
        `OFFSITE_PATH=medtablo\r\nexport OFFSITE_KEEP=1\r\nOFFSITE_SSH_KEY=${keyFile}\r\n` +
        `OFFSITE_AGE_RECIPIENT=${SECRET}\r\nEVIL=$(touch ${pwned})\r\nPATH=/nonexistent\r\nOFFSITE_KEEP=3\r\n`,
    );
    const r = run();
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(pwned)).toBe(false);
    expect(remoteFiles()).toContain('medtablo-daily-20261215-031500.dump.age');
  });

  it('a command substitution in a known key is a validation error, never executed', () => {
    const pwned = join(root, 'pwned2');
    writeWith({ OFFSITE_USER: `$(touch ${pwned})` });
    expect(run().status).not.toBe(0);
    expect(existsSync(pwned)).toBe(false);
  });

  it.each([
    ['OFFSITE_HOST', 'a b'],
    ['OFFSITE_HOST', '-oProxyCommand=x'],
    ['OFFSITE_USER', '-x'],
    ['OFFSITE_USER', 'a;b'],
    ['OFFSITE_PORT', 'abc'],
    ['OFFSITE_PORT', '0'],
    ['OFFSITE_PORT', '99999'],
    ['OFFSITE_PATH', '../x'],
    ['OFFSITE_PATH', '-x'],
    ['OFFSITE_PATH', '/'],
    ['OFFSITE_PATH', '/abs'],
    ['OFFSITE_PATH', 'a b'],
    ['OFFSITE_KEEP', '0'],
    ['OFFSITE_KEEP', 'abc'],
    ['OFFSITE_KEEP', '5000'],
    ['OFFSITE_MAX_AGE_HOURS', '0'],
    ['OFFSITE_AGE_RECIPIENT', 'not-an-age-key'],
    ['OFFSITE_KNOWN_HOSTS', '/nonexistent/known_hosts'],
    ['OFFSITE_SSH_KEY', '/nonexistent/key'],
    ['OFFSITE_SSH_KEY', '/tmp/a b'],
  ])('rejects %s=%s before any connection', (key, value) => {
    writeWith({ [key]: value });
    const r = run([], { CALL_LOG: join(root, 'calls-validate.log') });
    expect(r.status).not.toBe(0);
    expect(remoteFiles()).toEqual([]);
    expect(existsSync(join(root, 'calls-validate.log'))).toBe(false);
  });

  it('OFFSITE_KEEP=010 is read as decimal 10', () => {
    writeWith({ OFFSITE_KEEP: '010' });
    expect(run().status).toBe(0);
  });

  it('gpg needs a full 40-hex fingerprint', () => {
    writeWith({ OFFSITE_ENCRYPTION: 'gpg', OFFSITE_GPG_RECIPIENT: 'ops@example.test' });
    expect(run().status).not.toBe(0);
  });

  it('refuses an env file that is a symlink', () => {
    const real = `${envFile}.real`;
    writeRaw(readFileSync(envFile, 'utf8'));
    writeFileSync(real, readFileSync(envFile));
    chmodSync(real, 0o600);
    rmSync(envFile);
    symlinkSync(real, envFile);
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('посилання');
  });

  it('missing age binary: a clear error, nothing sent', () => {
    const bin2 = join(root, 'bin-noage');
    mkdirSync(bin2, { recursive: true });
    for (const n of ['ssh', 'rsync']) symlinkSync(join(bin, n), join(bin2, n));
    const r = spawnSync('bash', [script], {
      env: {
        PATH: `${bin2}:/usr/bin:/bin`,
        BACKUP_DIR: backup,
        OFFSITE_ENV_FILE: envFile,
        FAKE_REMOTE: remote,
      },
      encoding: 'utf8',
    });
    if (spawnSync('sh', ['-c', 'PATH=/usr/bin:/bin command -v age']).status === 0) return; // age really installed
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('age');
    expect(remoteFiles()).toEqual([]);
  });

  it('rotation touches only matching names, counts only copies with a checksum, and rotates apk separately', () => {
    const foreign = [
      'notes.txt',
      'medtablo-daily-x.dump.age',
      'other-daily-20261201-031500.dump.age',
    ];
    const truncated = ['medtablo-daily-20261230-031500.dump.age']; // no .sha256: not a real copy
    const apks = ['20261201', '20261202', '20261203', '20261204', '20261205'].flatMap((d) => [
      `apk-daily-${d}-031500.tar.age`,
      `apk-daily-${d}-031500.tar.age.sha256`,
    ]);
    seedRemote([...foreign, ...truncated, ...apks]);
    addDump('20261215-031500', 'apk');
    expect(run().status).toBe(0);
    const files = remoteFiles();
    for (const n of [...foreign, ...truncated]) expect(files).toContain(n);
    const kept = files.filter((n) => /^apk-daily-.*\.tar\.age$/.test(n));
    expect(kept).toEqual([
      'apk-daily-20261204-031500.tar.age',
      'apk-daily-20261205-031500.tar.age',
      'apk-daily-20261215-031500.tar.age',
    ]);
    expect(files).toContain('medtablo-daily-20261215-031500.dump.age');
  });

  it('--dry-run connects nowhere: succeeds even when ssh would fail', () => {
    const r = run(['--dry-run'], { FAIL_SSH: '1', CALL_LOG: join(root, 'calls-dry.log') });
    expect(r.status).toBe(0);
    expect(existsSync(join(root, 'calls-dry.log'))).toBe(false);
  });

  it('ssh and rsync are called with strict, non-interactive, key-only options and "--"', () => {
    const log = join(root, `calls-${Date.now()}.log`);
    expect(run([], { CALL_LOG: log }).status).toBe(0);
    const calls = readFileSync(log, 'utf8');
    const sshLine = calls.split('\n').find((l) => l.startsWith('ssh '));
    expect(sshLine).toContain('StrictHostKeyChecking=yes');
    expect(sshLine).toContain('BatchMode=yes');
    expect(sshLine).toContain(`-i ${keyFile}`);
    expect(sshLine).toContain('-F /dev/null');
    expect(sshLine).toContain('ClearAllForwardings=yes');
    expect(sshLine).toContain('PreferredAuthentications=publickey');
    const rsyncLine = calls.split('\n').find((l) => l.startsWith('rsync '));
    expect(rsyncLine).toContain('--partial-dir=.rsync-partial');
    expect(rsyncLine).not.toMatch(/ --partial /);
    expect(rsyncLine).toMatch(/ -- /);
  });

  it('real failure messages from ssh and rsync are scrubbed of host and user', () => {
    for (const env of [{ FAIL_SSH: '1' }, { FAIL_RSYNC: '1' }] as Record<string, string>[]) {
      const r = run([], env);
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/refused|failed/);
      const all = `${r.stdout}${r.stderr}`;
      expect(all).not.toContain('u123456');
      expect(all).not.toContain(USER);
    }
  });

  it('refuses a dump older than OFFSITE_MAX_AGE_HOURS', () => {
    const dump = join(backup, 'medtablo-daily-20261215-031500.dump');
    const old = new Date(Date.now() - 50 * 3_600_000);
    utimesSync(dump, old, old);
    const r = run();
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('старший');
    expect(remoteFiles()).toEqual([]);
    writeWith({ OFFSITE_MAX_AGE_HOURS: '100' });
    expect(run().status).toBe(0);
  });

  it('the newest dump without .sha256 (backup running) fails closed even if an older one is valid', () => {
    addDump('20261214-031500');
    writeFileSync(join(backup, 'medtablo-daily-20261216-031500.dump'), 'half-written');
    const r = run();
    expect(r.status).not.toBe(0);
    expect(remoteFiles()).toEqual([]);
    expect(existsSync(marker())).toBe(false);
  });

  it('removes stale temp directories of a killed run', () => {
    const stale = join(backup, '.offsite-tmp.OLD123');
    mkdirSync(stale);
    writeFileSync(join(stale, 'x.age'), 'x');
    expect(run().status).toBe(0);
    expect(existsSync(stale)).toBe(false);
  });
});
