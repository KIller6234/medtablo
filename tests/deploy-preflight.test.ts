// deploy/preflight.sh: the READ-ONLY pre-upgrade server check.
// Static part: the script text contains no writing commands (except the marked --try-native ones) and cannot print
// secrets. Behaviour part: the script runs against a sandbox with stub node/psql/systemctl/df/ss/nginx/... in PATH
// (no real server, no network) and every OK/WARN/FAIL/SKIP branch, the exit code and secret hygiene are checked.
import { spawnSync, execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../deploy/preflight.sh', import.meta.url));
const isRoot = process.getuid?.() === 0;

// Sentinel values: none of them may ever appear in the output, in logs of stubs' arguments or in `ps`-visible argv.
const SECRETS = [
  'FAKEPASSWORD0123',
  'FAKESESSIONSECRET0123456789abcdef0123456789abcdef0123456789abcdef',
  'FAKEQUEUESECRET0123456789abcdef0123456789abcdef0123456789abcdef',
  'FAKEALARMTOKEN0123',
  'FAKEPLATFORMSECRET0123456789abcdef0123456789abcdef0123456789abcd',
  'FAKETELEGRAMTOKEN0123',
  'FAKESMTPPASS0123',
  'FAKEOFFSITEHOST0123',
  'FAKEAGERECIPIENT0123',
  'postgresql://',
];

// ---------------------------------------------------------------------------------------------------------------
// Static checks of the script text
// ---------------------------------------------------------------------------------------------------------------

const src = existsSync(script) ? readFileSync(script, 'utf8') : '';
const rawLines = src.split('\n').filter((l) => !/^\s*#/.test(l));
// Lines that may write (only inside --try-native, into a mktemp directory) carry the marker in a trailing comment.
const markedLines = rawLines.filter((l) => l.includes('pf-allow-write'));
const stripTrailing = (l: string): string => l.replace(/\s#\s.*$/, '');
const noComments = rawLines.map(stripTrailing);
// Code that must be free of writing commands: everything except the explicitly marked --try-native lines.
const code = rawLines
  .filter((l) => !l.includes('pf-allow-write'))
  .map(stripTrailing)
  .join('\n');

// Removes the text of quoted strings (messages may say "rm", "cat" or ">" freely) but KEEPS the code of command
// substitutions inside them, so `"$(rm x)"` is still seen. Single quotes (awk programs) are removed completely.
function maskStrings(text: string): string {
  let i = 0;
  const skipSingle = (): void => {
    i++;
    while (i < text.length && text[i] !== "'") i++;
    i++;
  };
  const readDouble = (): string => {
    let kept = '';
    i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === '\\') {
        i += 2;
      } else if (text[i] === '$' && text[i + 1] === '(') {
        kept += `;${readSubst()};`;
      } else {
        i++;
      }
    }
    i++;
    return kept;
  };
  function readSubst(): string {
    i += 2;
    let depth = 1;
    let code = '';
    while (i < text.length && depth > 0) {
      const c = text[i] ?? '';
      if (c === "'") {
        skipSingle();
        code += "''";
      } else if (c === '"') {
        code += `""${readDouble()}`;
      } else if (c === '\\') {
        code += ' ';
        i += 2;
      } else if (c === '(') {
        depth++;
        code += c;
        i++;
      } else if (c === ')') {
        depth--;
        if (depth > 0) code += c;
        i++;
      } else {
        code += c;
        i++;
      }
    }
    return code;
  }
  let out = '';
  while (i < text.length) {
    const c = text[i] ?? '';
    if (c === "'") {
      skipSingle();
      out += "''";
    } else if (c === '"') {
      out += `""${readDouble()}`;
    } else if (c === '\\') {
      out += ' ';
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}
const codeNoStrings = maskStrings(code);
const maskedLines = maskStrings(code).split('\n');

describe('preflight.sh: static guarantees', () => {
  it('exists and is syntactically valid bash', () => {
    expect(existsSync(script)).toBe(true);
    const r = spawnSync('bash', ['-n', script], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
  });

  const hasShellcheck = spawnSync('shellcheck', ['--version']).status === 0;
  it.skipIf(!hasShellcheck)('passes shellcheck', () => {
    const r = spawnSync('shellcheck', ['-x', script], { encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
  });

  it('uses strict mode and has no tracing, eval or sourcing of env files', () => {
    expect(src).toMatch(/^set -euo pipefail$/m);
    expect(code).not.toMatch(/\bset\s+-[a-z]*x/);
    expect(code).not.toMatch(/\bbash\s+-x\b/);
    expect(code).not.toMatch(/(^|[;&|(`]|\$\()\s*eval\b/m);
    expect(code).not.toMatch(/(^|[;&|(`]|\$\()\s*(source|\.)\s+["$]/m);
  });

  it('contains no filesystem/package/service writing commands', () => {
    const cmd =
      /(^|[;&|(`]|\$\()\s*(sudo\s+)?(rm|mv|cp|tee|ln|touch|mkdir|rmdir|chmod|chown|chgrp|install|dd|truncate|shred|kill|pkill|killall|useradd|usermod|userdel|groupadd|apt|apt-get|dpkg|snap|pip|pip3|yum|dnf|crontab|visudo|mount|umount|sysctl|iptables|nft|mktemp)(?![\w-])/m;
    expect(codeNoStrings).not.toMatch(cmd);
    expect(codeNoStrings).not.toMatch(/\bsed\b[^\n|;]*\s-[a-zA-Z]*i/);
    expect(codeNoStrings).not.toMatch(
      /systemctl\s+(restart|start|stop|enable|disable|reload|daemon-reload|mask|unmask|kill|reset-failed|set-property|edit|link)\b/,
    );
    expect(codeNoStrings).not.toMatch(/\bufw\s+(?!status\b)\w/);
    expect(codeNoStrings).not.toMatch(
      /\bgit\b[^\n]*\s(checkout|pull|fetch|clone|reset|clean|commit|push|merge|rebase|stash|add|rm|gc)\b/,
    );
    expect(codeNoStrings).not.toMatch(
      /\bnpm\s+(install|i|ci|rebuild|run|exec|update|publish|link|prune|dedupe|audit|config|cache)\b/,
    );
    expect(codeNoStrings).not.toMatch(/\bfind\b[^\n]*(-delete|-exec|-ok|-fprint)/);
    expect(codeNoStrings).not.toMatch(/\bsystem\s*\(/);
    expect(codeNoStrings).not.toMatch(/\bprint[f]?\b[^;'\n]*>/);
  });

  it('has no output redirection except to /dev/null or between descriptors', () => {
    const redirects = codeNoStrings
      .replace(/[0-9&]?>\s*\/dev\/null/g, '')
      .replace(/[0-9]*>&[0-9]/g, '')
      .replace(/<<</g, '')
      .replace(/<\(/g, '');
    expect(redirects).not.toMatch(/>/);
  });

  it('only runs nginx -v, -t and -T', () => {
    const flags = [...codeNoStrings.matchAll(/\bnginx\s+(-\w+)/g)].map((m) => m[1]);
    expect(flags.length).toBeGreaterThan(0);
    for (const f of flags) expect(['-v', '-t', '-T']).toContain(f);
  });

  it('runs pg_restore only with --list and curl only as a plain GET', () => {
    for (const l of maskedLines.filter((x) => /\bpg_restore\b/.test(x))) {
      if (/(have|command -v)\s+pg_restore/.test(l)) continue;
      expect(l, l).toMatch(/--list/);
    }
    for (const l of maskedLines.filter((x) => /\bcurl\b/.test(x))) {
      if (/(have|command -v)\s+curl/.test(l)) continue;
      expect(l, l).not.toMatch(/\s-X\b|\s-d\b|--data|\s-T\b|\s-F\b|--upload|\s-O\b|--output-dir/);
      expect(l, l).toMatch(/-o \/dev\/null/);
    }
  });

  it('has no SQL that could modify the database', () => {
    expect(code).not.toMatch(
      /\b(insert\s+into|update\s+\S+\s+set|delete\s+from|drop\s+(table|database|index|schema)|create\s+(table|database|index|user|role)|alter\s+(table|database|system|role)|truncate\s|grant\s|revoke\s|vacuum\b|reindex\b)/i,
    );
    expect(code).toMatch(/default_transaction_read_only/);
  });

  it('never prints files or environments: no cat/head/tail of config, no bare env dump', () => {
    expect(codeNoStrings).not.toMatch(/(^|[;&|(`]|\$\()\s*(cat|less|more|strings|xxd|od)\s/m);
    expect(codeNoStrings).not.toMatch(/\b(head|tail)\b[^|;\n]*\$\{?(OFFSITE_)?ENV_FILE/);
    expect(codeNoStrings).not.toMatch(
      /(^|[;&|(`]|\$\()\s*(printenv|export\s+-p|declare\s+-\w*p|set)\s*($|[;&|)])/m,
    );
    expect(codeNoStrings).not.toMatch(/(^|[;&|(`]|\$\()\s*env\s*($|[;&|)])/m);
    // Every grep over an env file either only tests (-q/-c) or is the single whitelisted reader.
    const envGreps = noComments.filter(
      (l) => /\bgrep\b/.test(l) && /\$\{?(OFFSITE_)?ENV_FILE\}?/.test(l),
    );
    expect(envGreps.length).toBeGreaterThan(0);
    for (const l of envGreps) expect(l, l).toMatch(/grep\s+-[a-zA-Z]*[qc]|pf-env-public/);
    expect(src.match(/pf-env-public/g)?.length).toBe(1);
    // The `systemctl cat` output (may hold drop-in Environment=) and `nginx -T` output are only captured and grepped.
    for (const l of maskedLines.filter((x) => /systemctl cat|nginx -T/.test(x))) {
      expect(l, l).toMatch(/=""/);
    }
  });

  it('the whitelist of values the script may read contains no secret names', () => {
    const m = /pf-env-whitelist:\s*([A-Z_|]+)/.exec(src);
    expect(m, 'whitelist marker').not.toBeNull();
    const names = (m?.[1] ?? '').split('|').filter(Boolean);
    expect(names.length).toBeGreaterThan(3);
    for (const n of names)
      expect(n, n).not.toMatch(/SECRET|TOKEN|PASS|DATABASE|(^|_)AGE_|RECIPIENT|SMTP/);
  });

  it('keeps writing actions to the few marked --try-native lines inside a mktemp directory', () => {
    expect(markedLines.length).toBeGreaterThan(0);
    expect(markedLines.length).toBeLessThanOrEqual(6);
    for (const l of markedLines) {
      const ok =
        /mktemp -d/.test(l) ||
        /rm -rf -- "\$\{?NATIVE_TMP\}?"/.test(l) ||
        /npm\s+(install|rebuild)\b[^\n]*"\$\{?NATIVE_TMP\}?"/.test(l) ||
        /"\$\{?NATIVE_TMP\}?\/package\.json"/.test(l);
      expect(ok, l).toBe(true);
    }
    // The only rm is guarded to the mktemp directory.
    expect(src).toMatch(/pf-native\.\*\)/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Behaviour against a sandbox
// ---------------------------------------------------------------------------------------------------------------

interface Box {
  root: string;
  bin: string;
  log: string;
  tmp: string;
  run: (args?: string[], env?: Record<string, string>) => { code: number; out: string };
}

let box: Box;

function writeExec(path: string, body: string): void {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
}

function makeBox(): Box {
  const root = mkdtempSync(join(tmpdir(), 'medtablo-preflight-test-'));
  const bin = join(root, 'bin');
  const log = join(root, 'log');
  const tmp = join(root, 'tmp');
  const home = join(root, 'home');
  for (const d of [bin, log, tmp, home]) mkdirSync(d);
  const dirs = {
    backups: join(root, 'backups'),
    apk: join(root, 'apk'),
    pgdata: join(root, 'pgdata'),
    nginx: join(root, 'nginx'),
    systemd: join(root, 'systemd-run'),
    app: join(root, 'app'),
  };
  mkdirSync(dirs.backups, { mode: 0o700 });
  chmodSync(dirs.backups, 0o700);
  for (const d of [dirs.apk, dirs.pgdata, dirs.nginx, dirs.systemd, join(dirs.nginx, 'conf.d')]) {
    mkdirSync(d);
  }
  mkdirSync(join(dirs.app, 'releases'), { recursive: true });
  mkdirSync(join(dirs.pgdata, '16', 'main'), { recursive: true });

  // Stubs ----------------------------------------------------------------------------------------------------
  writeExec(
    join(bin, 'node'),
    `case "\${1:-}" in -v) echo "\${STUB_NODE_V:-v22.23.2}";; -e) exit "\${STUB_NODE_E_EXIT:-0}";; *) exit 0;; esac`,
  );
  writeExec(
    join(bin, 'id'),
    `if [ "\${1:-}" = "-u" ]; then echo "\${STUB_UID:-0}"; exit 0; fi
if [ "\${1:-}" = "medtablo" ]; then [ -z "\${STUB_NO_USER:-}" ] || exit 1; echo "uid=999(medtablo) gid=999(medtablo)"; exit 0; fi
exec /usr/bin/id "$@"`,
  );
  writeExec(
    join(bin, 'systemctl'),
    `cmd="\${1:-}"; shift || true
case "$cmd" in
  is-active) u="\${1:-}"; if [[ " \${STUB_INACTIVE:-} " == *" $u "* ]]; then echo inactive; exit 3; fi; echo active;;
  is-enabled) u="\${1:-}"; if [[ " \${STUB_DISABLED:-} " == *" $u "* ]]; then echo disabled; exit 1; fi; echo enabled;;
  cat) [ -n "\${STUB_UNIT_FILE:-}" ] && [ -f "$STUB_UNIT_FILE" ] || exit 1; cat "$STUB_UNIT_FILE";;
  list-timers) cat "\${STUB_TIMERS_FILE:-/dev/null}";;
  *) echo "systemctl $cmd $*" >> "$STUB_LOG_DIR/forbidden.log"; exit 0;;
esac`,
  );
  writeExec(
    join(bin, 'df'),
    `echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/sda1 \${STUB_DF_TOTAL:-100000000} 1000 \${STUB_DF_AVAIL:-60000000} 40% /"`,
  );
  writeExec(join(bin, 'ss'), `cat "\${STUB_SS_FILE:-/dev/null}"`);
  writeExec(
    join(bin, 'psql'),
    `echo "PGPASSWORD_SET=\${PGPASSWORD:+yes} PGHOST=\${PGHOST:-} PGOPTIONS=\${PGOPTIONS:-} ARGS: $*" >> "$STUB_LOG_DIR/psql.log"
[ -z "\${STUB_PSQL_FAIL:-}" ] || { echo "psql: error: connection to server failed" >&2; exit 2; }
case "$*" in
  *--version*) echo "psql (PostgreSQL) 16.4";;
  *_prisma_migrations*) echo "\${STUB_MIGS:-9|0}";;
  *pg_database_size*) echo "42 MB";;
  *server_version*) echo "\${STUB_PG_VER:-16.4}";;
  *) exit 1;;
esac`,
  );
  writeExec(
    join(bin, 'pg_isready'),
    `echo "pg_isready $*" >> "$STUB_LOG_DIR/pg_isready.log"; exit "\${STUB_PGREADY_EXIT:-0}"`,
  );
  writeExec(
    join(bin, 'pg_restore'),
    `echo "pg_restore $*" >> "$STUB_LOG_DIR/pg_restore.log"; [ -z "\${STUB_PGRESTORE_EXIT:-}" ] || exit "$STUB_PGRESTORE_EXIT"; echo "; Archive created"; echo "1; 1259 1 TABLE public Doctor medtablo"`,
  );
  writeExec(
    join(bin, 'nginx'),
    `case "\${1:-}" in
  -v) echo "nginx version: nginx/1.24.0" >&2;;
  -t) echo "nginx -t" >> "$STUB_LOG_DIR/nginx.log"; exit "\${STUB_NGINX_T_EXIT:-0}";;
  -T) echo "nginx -T" >> "$STUB_LOG_DIR/nginx.log"; cat "\${STUB_NGINX_CONF:-/dev/null}";;
  *) echo "nginx $*" >> "$STUB_LOG_DIR/forbidden.log"; exit 1;;
esac`,
  );
  writeExec(
    join(bin, 'ufw'),
    `echo "ufw $*" >> "$STUB_LOG_DIR/ufw.log"; cat "\${STUB_UFW_FILE:-/dev/null}"`,
  );
  writeExec(
    join(bin, 'curl'),
    `echo "curl $*" >> "$STUB_LOG_DIR/curl.log"; [ -z "\${STUB_CURL_EXIT:-}" ] || exit "$STUB_CURL_EXIT"; cat "\${STUB_CURL_FILE:-/dev/null}"`,
  );
  writeExec(
    join(bin, 'getent'),
    `[ -z "\${STUB_NO_DNS:-}" ] || exit 2; echo "104.21.1.1 \${2:-host}"`,
  );
  writeExec(
    join(bin, 'dpkg-query'),
    `[ "\${STUB_NODEJS_PKG:-}" != none ] || exit 1; echo "\${STUB_NODEJS_PKG:-22.23.2-1nodesource1}"`,
  );
  writeExec(
    join(bin, 'npm'),
    `echo "npm cwd=$PWD HOME=\${HOME:-} args: $*" >> "$STUB_LOG_DIR/npm.log"; exit "\${STUB_NPM_EXIT:-0}"`,
  );
  for (const tool of ['gcc', 'make', 'python3', 'age']) {
    if (tool !== 'age') writeExec(join(bin, tool), 'exit 0');
  }

  // Fixtures -------------------------------------------------------------------------------------------------
  writeFileSync(
    join(root, 'os-release'),
    'NAME="Ubuntu"\nVERSION_ID="24.04"\nID=ubuntu\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n',
  );
  writeFileSync(
    join(root, 'meminfo'),
    'MemTotal:        8000000 kB\nMemAvailable:    5000000 kB\nSwapTotal:       2000000 kB\n',
  );
  writeFileSync(join(root, 'cpuinfo'), 'processor\t: 0\nflags\t\t: fpu sse sse4_1 sse4_2 avx\n');
  writeFileSync(
    join(root, 'medtablo.env'),
    [
      'NODE_ENV=production',
      'PORT=3000',
      'HOST=127.0.0.1',
      'DATABASE_URL=postgresql://medtablo:FAKEPASSWORD0123@127.0.0.1:5432/medtablo',
      'PUBLIC_URL=https://display.itbells.app',
      `SESSION_SECRET=${SECRETS[1]}`,
      `QUEUE_KEY_SECRET=${SECRETS[2]}`,
      'UKRAINEALARM_TOKEN=FAKEALARMTOKEN0123',
      'CLOUDFLARE_MODE=true',
      `PLATFORM_KEY_SECRET=${SECRETS[4]}`,
      'PLATFORM_ORIGINS=https://display.itbells.app',
      'CABINET_ORIGIN=https://display.itbells.app',
      `APK_STORAGE_DIR=${dirs.apk}`,
      `BACKUP_DIR=${dirs.backups}`,
      `MONITOR_DISK_PATH=${dirs.pgdata}`,
      'TELEGRAM_BOT_TOKEN=FAKETELEGRAMTOKEN0123',
      'TELEGRAM_CHAT_ID=-1001234',
      'SMTP_HOST=smtp.example.org',
      'SMTP_FROM=no-reply@example.org',
      'SMTP_USER=mailer@example.org',
      'SMTP_PASS=FAKESMTPPASS0123',
      '',
    ].join('\n'),
    { mode: 0o640 },
  );
  chmodSync(join(root, 'medtablo.env'), 0o640);
  writeFileSync(
    join(root, 'unit'),
    [
      '# /etc/systemd/system/medtablo.service',
      '[Service]',
      'User=medtablo',
      'EnvironmentFile=/etc/medtablo/medtablo.env',
      `ExecStart=/usr/bin/env NODE_ENV=production ${bin}/node --enable-source-maps apps/server/dist/index.js`,
      `ReadWritePaths=${dirs.apk}`,
      'InaccessiblePaths=/etc/medtablo/offsite /etc/medtablo/offsite.env',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, 'nginx.conf'),
    [
      'limit_req_zone $binary_remote_addr zone=apk_upload:1m rate=6r/m;',
      'limit_req_zone $binary_remote_addr zone=widget:1m rate=30r/s;',
      'server {',
      '  server_name display.itbells.app;',
      '  location ^~ /admin/ { try_files $uri /admin/index.html; }',
      '  location ^~ /organization/ { try_files $uri /organization/index.html; }',
      '  location ^~ /widget/ { proxy_pass http://127.0.0.1:3000; }',
      '  location ~ ^/ws(/|$) { proxy_set_header Upgrade $http_upgrade; proxy_pass http://127.0.0.1:3000; }',
      '}',
      '',
    ].join('\n'),
  );
  writeFileSync(join(dirs.nginx, 'conf.d', 'site.conf'), readFileSync(join(root, 'nginx.conf')));
  writeFileSync(
    join(root, 'ss'),
    [
      'State Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
      'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=1234,fd=19))',
      'LISTEN 0 200 127.0.0.1:5432 0.0.0.0:*',
      'LISTEN 0 511 0.0.0.0:80 0.0.0.0:*',
      'LISTEN 0 128 0.0.0.0:22 0.0.0.0:*',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, 'timers'),
    'Thu 2026-12-18 03:17:00 UTC 10h left Wed 2026-12-17 03:16:00 UTC 13h ago medtablo-backup.timer medtablo-backup.service\n',
  );
  writeFileSync(
    join(root, 'ufw'),
    [
      'Status: active',
      '',
      'To                         Action      From',
      '--                         ------      ----',
      '22/tcp                     ALLOW       Anywhere',
      '80/tcp                     ALLOW       Anywhere',
      '443/tcp                    ALLOW       Anywhere',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(root, 'curl'),
    [
      'HTTP/2 200 ',
      'server: cloudflare',
      'cf-ray: 8abc-WAW',
      'cf-cache-status: DYNAMIC',
      'strict-transport-security: max-age=15552000; includeSubDomains',
      '',
    ].join('\r\n'),
  );
  // A healthy backup directory: a fresh daily dump with its checksum and the success marker.
  writeFileSync(join(dirs.backups, 'medtablo-daily-20261217-031500.dump'), Buffer.alloc(4096, 1), {
    mode: 0o600,
  });
  writeFileSync(
    join(dirs.backups, 'medtablo-daily-20261217-031500.dump.sha256'),
    `${execFileSync('sha256sum', [join(dirs.backups, 'medtablo-daily-20261217-031500.dump')], { encoding: 'utf8' }).split(' ')[0]}  medtablo-daily-20261217-031500.dump\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(dirs.backups, '.last-success'), '2026-12-17T03:15:00Z\n', { mode: 0o600 });
  // Current app release.
  mkdirSync(join(dirs.app, 'releases', '20261208-120000-318fc3c'));

  const baseEnv: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: home,
    TMPDIR: tmp,
    ENV_FILE: join(root, 'medtablo.env'),
    OFFSITE_ENV_FILE: join(root, 'no-offsite.env'),
    BACKUP_DIR: dirs.backups,
    APK_STORAGE_DIR: dirs.apk,
    PF_OS_RELEASE: join(root, 'os-release'),
    PF_MEMINFO: join(root, 'meminfo'),
    PF_CPUINFO: join(root, 'cpuinfo'),
    PF_PG_DIR: dirs.pgdata,
    PF_PG_LIB_DIR: join(root, 'pglib'),
    PF_NGINX_DIR: dirs.nginx,
    PF_SYSTEMD_DIR: dirs.systemd,
    PF_CRON_DIR: join(root, 'cron.d'),
    PF_APP_ROOT: dirs.app,
    STUB_LOG_DIR: log,
    STUB_UNIT_FILE: join(root, 'unit'),
    STUB_SS_FILE: join(root, 'ss'),
    STUB_TIMERS_FILE: join(root, 'timers'),
    STUB_NGINX_CONF: join(root, 'nginx.conf'),
    STUB_UFW_FILE: join(root, 'ufw'),
    STUB_CURL_FILE: join(root, 'curl'),
    STUB_UID: '0',
  };

  return {
    root,
    bin,
    log,
    tmp,
    run: (args = [], env = {}) => {
      const r = spawnSync('bash', [script, ...args], {
        env: { ...baseEnv, ...env },
        encoding: 'utf8',
        timeout: 60_000,
      });
      return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
    },
  };
}

beforeEach(() => {
  box = makeBox();
});
afterEach(() => rmSync(box.root, { recursive: true, force: true }));

function counts(out: string): { ok: number; warn: number; fail: number; skip: number } {
  const m = /^PREFLIGHT: (\d+) OK, (\d+) WARN, (\d+) FAIL, (\d+) SKIP$/m.exec(out);
  expect(m, `summary line in:\n${out}`).not.toBeNull();
  return { ok: +(m?.[1] ?? 0), warn: +(m?.[2] ?? 0), fail: +(m?.[3] ?? 0), skip: +(m?.[4] ?? 0) };
}
const line = (out: string, level: string, text: RegExp | string): boolean =>
  out
    .split('\n')
    .some(
      (l) =>
        l.startsWith(`[${level}] `) && (typeof text === 'string' ? l.includes(text) : text.test(l)),
    );
const logOf = (name: string): string => {
  const p = join(box.log, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
};
function snapshot(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const st = statSync(p);
      if (e.isDirectory()) {
        out.push(`d ${p} ${st.mode.toString(8)}`);
        walk(p);
      } else {
        out.push(`f ${p} ${st.mode.toString(8)} ${st.size} ${st.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out.sort();
}
const ageFile = (p: string, hours: number): void => {
  const t = new Date(Date.now() - hours * 3600_000);
  utimesSync(p, t, t);
};

describe('preflight.sh: healthy server', () => {
  it('exits 0, prints the summary, a "what to do" block and OK for the main checks', () => {
    const r = box.run();
    expect(r.out).toMatch(/\[OK\] /);
    expect(counts(r.out).fail).toBe(0);
    expect(r.code).toBe(0);
    expect(line(r.out, 'OK', /ОС.*Ubuntu 24\.04/)).toBe(true);
    expect(line(r.out, 'OK', /Node\.js.*v22\.23\.2/)).toBe(true);
    expect(line(r.out, 'OK', 'systemd medtablo')).toBe(true);
    expect(line(r.out, 'OK', /Бекап.*останній дамп/)).toBe(true);
    expect(line(r.out, 'OK', /Бекап.*\.last-success/)).toBe(true);
    expect(r.out).toMatch(/Що зробити/);
  });

  it('SKIPs the opt-in checks with a reason and does not touch the network or the DB', () => {
    const r = box.run();
    expect(line(r.out, 'SKIP', /Нативні модулі.*--try-native/)).toBe(true);
    expect(line(r.out, 'SKIP', /Cloudflare.*--online/)).toBe(true);
    expect(line(r.out, 'SKIP', /БД.*--db-url-env/)).toBe(true);
    expect(line(r.out, 'SKIP', /цілісність.*--check-dump/)).toBe(true);
    expect(logOf('curl.log')).toBe('');
    expect(logOf('psql.log')).toBe('');
    expect(logOf('npm.log')).toBe('');
    expect(logOf('pg_restore.log')).toBe('');
    expect(logOf('forbidden.log')).toBe('');
  });

  it('changes nothing in the sandbox (files, modes, sizes, mtimes) and leaves the temp dir empty', () => {
    const before = snapshot(box.root);
    box.run(['--check-dump']);
    box.run(['--try-native'], { STUB_UID: '1000' });
    // The logs of the stubs are written by the stubs, not by the script: compare everything but the log dir.
    const strip = (a: string[]) => a.filter((x) => !x.includes(`${box.log}`));
    expect(strip(snapshot(box.root))).toEqual(strip(before));
    expect(readdirSync(box.tmp)).toEqual([]);
  });
});

describe('preflight.sh: secrets are never printed', () => {
  it('prints no value from the env file or from the database URL (default run, all options)', () => {
    const url = 'postgresql://medtablo:FAKEPASSWORD0123@127.0.0.1:5432/medtablo';
    const outs = [
      box.run().out,
      box.run(['--check-dump', '--online', '--db-url-env', 'PF_TEST_URL'], { PF_TEST_URL: url })
        .out,
      box.run(['--db-url-env', 'PF_TEST_URL'], { PF_TEST_URL: url, STUB_PSQL_FAIL: '1' }).out,
      box.run(['--try-native'], { STUB_UID: '1000' }).out,
    ];
    for (const out of outs) {
      for (const s of SECRETS) expect(out, s).not.toContain(s);
      expect(out).not.toContain('5432/medtablo');
    }
  });

  it('prints env variable NAMES only: missing names are listed, values never', () => {
    const env = join(box.root, 'medtablo.env');
    const text = readFileSync(env, 'utf8')
      .split('\n')
      .filter((l) => !/^(PLATFORM_KEY_SECRET|CABINET_ORIGIN)=/.test(l))
      .join('\n');
    writeFileSync(env, text);
    const r = box.run();
    expect(line(r.out, 'WARN', /PLATFORM_KEY_SECRET/)).toBe(true);
    expect(line(r.out, 'WARN', /CABINET_ORIGIN/)).toBe(true);
    expect(r.out).toMatch(/UPGRADE_PLATFORM\.md, крок 2/);
    for (const s of SECRETS) expect(r.out).not.toContain(s);
    expect(r.code).toBe(0);
  });

  it('passes the DB password only through the environment of psql, read-only, never as an argument', () => {
    const url = 'postgresql://medtablo:FAKEPASSWORD0123@127.0.0.1:5432/medtablo';
    const r = box.run(['--db-url-env', 'PF_TEST_URL'], { PF_TEST_URL: url });
    const log = logOf('psql.log');
    expect(log).toMatch(/PGPASSWORD_SET=yes/);
    expect(log).not.toContain('FAKEPASSWORD0123');
    expect(log).not.toContain('postgresql://');
    expect(log).toMatch(/default_transaction_read_only=on/);
    expect(line(r.out, 'OK', /БД.*міграцій.*9/)).toBe(true);
    expect(line(r.out, 'OK', /БД.*42 MB/)).toBe(true);
  });

  it('does not accept an invalid variable name for --db-url-env', () => {
    const r = box.run(['--db-url-env', 'a b;rm']);
    expect(r.code).toBe(2);
    expect(r.out).toMatch(/--db-url-env/);
  });
});

describe('preflight.sh: exit code and levels', () => {
  it('exit code 1 and a FAIL line when Node.js is too old; WARN for Node 20 pointing to UPGRADE step 1', () => {
    const old = box.run([], { STUB_NODE_V: 'v18.19.0' });
    expect(old.code).toBe(1);
    expect(line(old.out, 'FAIL', /Node\.js.*v18\.19\.0/)).toBe(true);
    expect(counts(old.out).fail).toBeGreaterThan(0);

    const n20 = box.run([], { STUB_NODE_V: 'v20.20.0' });
    expect(n20.code).toBe(0);
    expect(line(n20.out, 'WARN', /Node\.js.*v20\.20\.0.*потрібне оновлення/)).toBe(true);
    expect(n20.out).toMatch(/UPGRADE_PLATFORM\.md, крок 1/);
  });

  it('classifies free disk space: OK, WARN below 15 percent, FAIL below 2 GB', () => {
    const okRun = box.run();
    expect(line(okRun.out, 'OK', /Диск \(\/\)/)).toBe(true);
    const warn = box.run([], { STUB_DF_TOTAL: '100000000', STUB_DF_AVAIL: '10000000' });
    expect(line(warn.out, 'WARN', /Диск \(\/\)/)).toBe(true);
    expect(warn.code).toBe(0);
    const fail = box.run([], { STUB_DF_TOTAL: '100000000', STUB_DF_AVAIL: '1000000' });
    expect(line(fail.out, 'FAIL', /Диск \(\/\)/)).toBe(true);
    expect(fail.code).toBe(1);
  });

  it('WARNs about low memory and a missing swap; FAILs without SSE4.2; WARNs on non-24.04 Ubuntu', () => {
    writeFileSync(
      join(box.root, 'meminfo'),
      'MemTotal: 1800000 kB\nMemAvailable: 900000 kB\nSwapTotal: 0 kB\n',
    );
    writeFileSync(join(box.root, 'cpuinfo'), 'flags : fpu sse sse2\n');
    writeFileSync(
      join(box.root, 'os-release'),
      'ID=ubuntu\nVERSION_ID="22.04"\nPRETTY_NAME="Ubuntu 22.04.4 LTS"\n',
    );
    const r = box.run();
    expect(line(r.out, 'WARN', /Пам'ять/)).toBe(true);
    expect(line(r.out, 'WARN', /Swap/)).toBe(true);
    expect(line(r.out, 'FAIL', /SSE4\.2/)).toBe(true);
    expect(line(r.out, 'WARN', /ОС.*22\.04/)).toBe(true);
    expect(r.code).toBe(1);
  });

  it('reports an unknown option with exit code 2', () => {
    const r = box.run(['--rm-rf']);
    expect(r.code).toBe(2);
  });

  it('--help prints usage and exits 0 without checks', () => {
    const r = box.run(['--help']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/--online/);
    expect(r.out).not.toMatch(/^PREFLIGHT:/m);
  });
});

describe('preflight.sh: PostgreSQL', () => {
  it('FAILs when PostgreSQL listens on all interfaces, OK when on loopback only', () => {
    expect(line(box.run().out, 'OK', /PostgreSQL.*127\.0\.0\.1/)).toBe(true);
    writeFileSync(
      join(box.root, 'ss'),
      'LISTEN 0 200 0.0.0.0:5432 0.0.0.0:*\nLISTEN 0 511 127.0.0.1:3000 0.0.0.0:*\n',
    );
    const r = box.run();
    expect(line(r.out, 'FAIL', /PostgreSQL.*(0\.0\.0\.0|назовні)/)).toBe(true);
    expect(r.code).toBe(1);
  });

  it('FAILs when pg_isready says the server is not accepting connections', () => {
    const r = box.run([], { STUB_PGREADY_EXIT: '2' });
    expect(line(r.out, 'FAIL', /PostgreSQL.*(pg_isready|не приймає)/)).toBe(true);
  });

  it('migrations: 9 OK (v0.5), more than 9 WARN, fewer than 9 or unfinished FAIL, no connection FAIL', () => {
    const url = 'postgresql://medtablo:FAKEPASSWORD0123@127.0.0.1:5432/medtablo';
    const withUrl = (env: Record<string, string>) =>
      box.run(['--db-url-env', 'PF_TEST_URL'], { PF_TEST_URL: url, ...env });
    expect(line(withUrl({}).out, 'OK', /міграцій.*9/)).toBe(true);
    const more = withUrl({ STUB_MIGS: '18|0' });
    expect(line(more.out, 'WARN', /міграцій.*18/)).toBe(true);
    expect(more.code).toBe(0);
    const fewer = withUrl({ STUB_MIGS: '5|0' });
    expect(line(fewer.out, 'FAIL', /міграцій.*5/)).toBe(true);
    expect(fewer.code).toBe(1);
    expect(line(withUrl({ STUB_MIGS: '9|1' }).out, 'FAIL', /не завершен/)).toBe(true);
    const down = withUrl({ STUB_PSQL_FAIL: '1' });
    expect(line(down.out, 'FAIL', /БД.*не вдалося/)).toBe(true);
    expect(down.out).not.toContain('connection to server failed');
  });

  it('SKIPs the DB part when the named variable is empty or unset', () => {
    const r = box.run(['--db-url-env', 'PF_NOT_SET']);
    expect(line(r.out, 'SKIP', /БД.*PF_NOT_SET/)).toBe(true);
    expect(logOf('psql.log')).toBe('');
  });
});

describe('preflight.sh: systemd and nginx', () => {
  it('FAILs when the medtablo service is inactive and WARNs for a disabled one', () => {
    const r = box.run([], { STUB_INACTIVE: 'medtablo', STUB_DISABLED: 'medtablo' });
    expect(line(r.out, 'FAIL', /systemd medtablo.*inactive/)).toBe(true);
    expect(line(r.out, 'WARN', /автозапуск/)).toBe(true);
    expect(r.code).toBe(1);
  });

  it('WARNs about an old unit without ReadWritePaths/InaccessiblePaths (UPGRADE step 3)', () => {
    writeFileSync(
      join(box.root, 'unit'),
      `[Service]\nUser=medtablo\nEnvironmentFile=/etc/medtablo/medtablo.env\nExecStart=/usr/bin/env NODE_ENV=production ${box.bin}/node x.js\n`,
    );
    const r = box.run();
    expect(line(r.out, 'WARN', /ReadWritePaths/)).toBe(true);
    expect(line(r.out, 'WARN', /InaccessiblePaths/)).toBe(true);
    expect(r.out).toMatch(/UPGRADE_PLATFORM\.md, крок 3/);
    expect(r.code).toBe(0);
  });

  it('WARNs when the unit runs a different node than the one in PATH (nvm or a second install)', () => {
    mkdirSync(join(box.root, 'alt'));
    const other = join(box.root, 'alt', 'node');
    writeExec(other, 'echo v20.1.0');
    writeFileSync(
      join(box.root, 'unit'),
      `[Service]\nUser=medtablo\nEnvironmentFile=/x\nExecStart=${other} x.js\nReadWritePaths=${join(box.root, 'apk')}\nInaccessiblePaths=/etc/medtablo/offsite\n`,
    );
    const r = box.run();
    expect(line(r.out, 'WARN', /Node\.js.*юніт.*v20\.1\.0/)).toBe(true);
  });

  it('WARNs about nvm instead of NodeSource', () => {
    const r = box.run([], { STUB_NODEJS_PKG: 'none' });
    expect(line(r.out, 'WARN', /Node\.js.*(джерело|NodeSource)/)).toBe(true);
  });

  it('SKIPs nginx -t without root (the stub is never called with -t), runs it as root', () => {
    const user = box.run([], { STUB_UID: '1000' });
    expect(line(user.out, 'SKIP', /nginx.*-t.*root/)).toBe(true);
    expect(logOf('nginx.log')).not.toMatch(/nginx -t/);
    expect(line(user.out, 'OK', /nginx.*server_name.*display\.itbells\.app/)).toBe(true);
    rmSync(join(box.log, 'nginx.log'), { force: true });
    const root = box.run([], { STUB_UID: '0' });
    expect(logOf('nginx.log')).toMatch(/nginx -T|nginx -t/);
    expect(line(root.out, 'OK', /nginx.*(синтаксис|-t)/)).toBe(true);
    const bad = box.run([], {
      STUB_UID: '0',
      STUB_NGINX_T_EXIT: '1',
      STUB_NGINX_CONF: '/dev/null',
    });
    expect(line(bad.out, 'FAIL', /nginx.*(-t|конфіг)/)).toBe(true);
  });

  it('WARNs when /organization/, /admin/ or the apk_upload zone are not in the nginx config yet', () => {
    const conf = 'server {\n  server_name display.itbells.app;\n  location /admin/ { }\n}\n';
    writeFileSync(join(box.root, 'nginx', 'conf.d', 'site.conf'), conf);
    const r = box.run([], { STUB_UID: '1000' });
    expect(line(r.out, 'WARN', /\/organization\//)).toBe(true);
    expect(line(r.out, 'WARN', /\/ws/)).toBe(true);
    expect(line(r.out, 'WARN', /apk_upload/)).toBe(true);
    expect(line(r.out, 'WARN', /location \/widget\//)).toBe(true);
    expect(r.out).toMatch(/UPGRADE_PLATFORM\.md, крок 4/);
  });
});

describe('preflight.sh: env file', () => {
  it('FAILs when the env file is missing, world-readable or lacks base variables', () => {
    const missing = box.run([], { ENV_FILE: join(box.root, 'nope.env') });
    expect(line(missing.out, 'FAIL', /env-файл.*не існує/)).toBe(true);
    expect(missing.code).toBe(1);

    chmodSync(join(box.root, 'medtablo.env'), 0o644);
    const wide = box.run();
    expect(line(wide.out, 'FAIL', /env-файл.*права 644/)).toBe(true);
    expect(wide.code).toBe(1);
    chmodSync(join(box.root, 'medtablo.env'), 0o600);
    expect(line(box.run().out, 'OK', /env-файл.*права 600/)).toBe(true);

    const text = readFileSync(join(box.root, 'medtablo.env'), 'utf8')
      .split('\n')
      .filter((l) => !l.startsWith('SESSION_SECRET='))
      .join('\n');
    writeFileSync(join(box.root, 'medtablo.env'), text);
    const base = box.run();
    expect(line(base.out, 'FAIL', /SESSION_SECRET/)).toBe(true);
    expect(base.code).toBe(1);
  });

  it('treats empty values and <placeholders> as not set', () => {
    const env = join(box.root, 'medtablo.env');
    const text = readFileSync(env, 'utf8')
      .replace(/^PLATFORM_KEY_SECRET=.*$/m, 'PLATFORM_KEY_SECRET=')
      .replace(/^CABINET_ORIGIN=.*$/m, 'CABINET_ORIGIN=<адреса>');
    writeFileSync(env, text);
    const r = box.run();
    expect(line(r.out, 'WARN', /PLATFORM_KEY_SECRET/)).toBe(true);
    expect(line(r.out, 'WARN', /CABINET_ORIGIN/)).toBe(true);
  });

  it.skipIf(isRoot)('SKIPs name checks when the env file cannot be read (no root)', () => {
    chmodSync(join(box.root, 'medtablo.env'), 0o000);
    const r = box.run([], { STUB_UID: '1000' });
    expect(line(r.out, 'SKIP', /env-файл.*(змінні|читан|root)/)).toBe(true);
    expect(r.out).not.toMatch(/PLATFORM_KEY_SECRET/);
  });

  it('WARNs when only one of the Telegram variables or SMTP pair is set', () => {
    const env = join(box.root, 'medtablo.env');
    writeFileSync(env, readFileSync(env, 'utf8').replace(/^TELEGRAM_CHAT_ID=.*$/m, ''));
    expect(line(box.run().out, 'WARN', /TELEGRAM/)).toBe(true);
  });

  it.each(['SMTP_USER', 'SMTP_PASS'])(
    'WARNs without %s of the SMTP pair, no value shown',
    (name) => {
      const env = join(box.root, 'medtablo.env');
      writeFileSync(env, readFileSync(env, 'utf8').replace(new RegExp(`^${name}=.*$`, 'm'), ''));
      const { out } = box.run();
      expect(line(out, 'WARN', /SMTP_USER і SMTP_PASS/)).toBe(true);
      expect(out).not.toContain('FAKESMTPPASS0123');
      expect(out).not.toContain('mailer@example.org');
    },
  );
});

describe('preflight.sh: backups', () => {
  it('FAILs without any daily dump, WARNs for a stale marker, FAILs for a tiny dump', () => {
    const d = box.run();
    const dump = join(box.root, 'backups', 'medtablo-daily-20261217-031500.dump');
    expect(line(d.out, 'OK', /Бекап.*останній дамп/)).toBe(true);

    ageFile(join(box.root, 'backups', '.last-success'), 30);
    const stale = box.run();
    expect(line(stale.out, 'WARN', /Бекап.*\.last-success.*(30|старіший)/)).toBe(true);

    writeFileSync(dump, Buffer.alloc(100));
    expect(line(box.run().out, 'FAIL', /Бекап.*(малий|розмір)/)).toBe(true);

    rmSync(dump);
    rmSync(`${dump}.sha256`);
    const none = box.run();
    expect(line(none.out, 'FAIL', /Бекап.*немає/)).toBe(true);
    expect(none.code).toBe(1);
  });

  it('FAILs when the newest daily dump is older than 50 hours, WARNs between 26 and 50', () => {
    const dump = join(box.root, 'backups', 'medtablo-daily-20261217-031500.dump');
    ageFile(dump, 30);
    expect(line(box.run().out, 'WARN', /Бекап.*останній дамп/)).toBe(true);
    ageFile(dump, 80);
    expect(line(box.run().out, 'FAIL', /Бекап.*останній дамп/)).toBe(true);
  });

  it('WARNs about a backup directory wider than 700 and a missing marker', () => {
    chmodSync(join(box.root, 'backups'), 0o755);
    rmSync(join(box.root, 'backups', '.last-success'));
    const r = box.run();
    expect(line(r.out, 'WARN', /Бекап.*права 755/)).toBe(true);
    expect(line(r.out, 'WARN', /Бекап.*\.last-success.*немає/)).toBe(true);
  });

  it('--check-dump runs pg_restore --list only; a broken dump is a FAIL; the default run does not call it', () => {
    const ok = box.run(['--check-dump']);
    expect(line(ok.out, 'OK', /Бекап.*цілісність/)).toBe(true);
    const calls = logOf('pg_restore.log').trim().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^pg_restore --list /);
    const bad = box.run(['--check-dump'], { STUB_PGRESTORE_EXIT: '1' });
    expect(line(bad.out, 'FAIL', /Бекап.*цілісність/)).toBe(true);
    expect(bad.code).toBe(1);
  });

  it('--check-dump FAILs when the stored checksum does not match', () => {
    writeFileSync(
      join(box.root, 'backups', 'medtablo-daily-20261217-031500.dump.sha256'),
      `${'0'.repeat(64)}  medtablo-daily-20261217-031500.dump\n`,
    );
    const r = box.run(['--check-dump']);
    expect(line(r.out, 'FAIL', /Бекап.*(sha256|контрольн)/)).toBe(true);
  });

  it('timer: OK when enabled and listed, FAIL when neither a timer nor a cron entry exists', () => {
    expect(line(box.run().out, 'OK', /Таймер бекапу/)).toBe(true);
    writeFileSync(join(box.root, 'timers'), '0 timers listed.\n');
    const r = box.run([], {
      STUB_DISABLED: 'medtablo-backup.timer',
      STUB_INACTIVE: 'medtablo-backup.timer',
    });
    expect(line(r.out, 'FAIL', /Таймер бекапу/)).toBe(true);
    mkdirSync(join(box.root, 'cron.d'));
    writeFileSync(
      join(box.root, 'cron.d', 'medtablo'),
      '15 3 * * * medtablo /opt/medtablo/current/deploy/backup.sh daily\n',
    );
    const withCron = box.run([], {
      STUB_DISABLED: 'medtablo-backup.timer',
      STUB_INACTIVE: 'medtablo-backup.timer',
    });
    expect(line(withCron.out, 'OK', /Таймер бекапу.*cron/)).toBe(true);
  });
});

describe('preflight.sh: offsite backup', () => {
  const offsiteEnv = (box2: Box): string => join(box2.root, 'offsite.env');
  function writeOffsite(mode: number, extra = ''): void {
    writeFileSync(
      offsiteEnv(box),
      [
        'OFFSITE_HOST=FAKEOFFSITEHOST0123.your-storagebox.de',
        'OFFSITE_USER=u123456',
        'OFFSITE_PATH=medtablo',
        `OFFSITE_SSH_KEY=${join(box.root, 'id_ed25519')}`,
        'OFFSITE_AGE_RECIPIENT=age1FAKEAGERECIPIENT0123',
        extra,
        '',
      ].join('\n'),
      { mode },
    );
    chmodSync(offsiteEnv(box), mode);
    writeFileSync(join(box.root, 'id_ed25519'), 'FAKEPRIVATEKEY\n', { mode: 0o600 });
    chmodSync(join(box.root, 'id_ed25519'), 0o600);
  }

  it('SKIPs when offsite.env does not exist yet (credentials pending)', () => {
    const r = box.run();
    expect(line(r.out, 'SKIP', /Офсайт.*(не налаштовано|немає)/)).toBe(true);
  });

  it('checks mode 600, variable NAMES and the marker age; prints no value', () => {
    writeOffsite(0o600);
    writeFileSync(join(box.root, 'backups', '.offsite-last-success'), 'x\n', { mode: 0o600 });
    const ok = box.run([], { OFFSITE_ENV_FILE: offsiteEnv(box) });
    expect(line(ok.out, 'OK', /Офсайт.*права 600/)).toBe(true);
    expect(line(ok.out, 'OK', /Офсайт.*OFFSITE_AGE_RECIPIENT/)).toBe(true);
    expect(line(ok.out, 'OK', /Офсайт.*\.offsite-last-success/)).toBe(true);
    for (const s of SECRETS) expect(ok.out).not.toContain(s);
    expect(ok.out).not.toContain('u123456');

    ageFile(join(box.root, 'backups', '.offsite-last-success'), 60);
    expect(
      line(
        box.run([], { OFFSITE_ENV_FILE: offsiteEnv(box) }).out,
        'WARN',
        /Офсайт.*\.offsite-last-success/,
      ),
    ).toBe(true);
  });

  it('FAILs on a world-readable offsite.env and WARNs on a missing required name', () => {
    writeOffsite(0o644);
    const r = box.run([], { OFFSITE_ENV_FILE: offsiteEnv(box) });
    expect(line(r.out, 'FAIL', /Офсайт.*права 644/)).toBe(true);
    expect(r.code).toBe(1);
    writeFileSync(offsiteEnv(box), 'OFFSITE_HOST=h\n', { mode: 0o600 });
    chmodSync(offsiteEnv(box), 0o600);
    const r2 = box.run([], { OFFSITE_ENV_FILE: offsiteEnv(box) });
    expect(line(r2.out, 'WARN', /Офсайт.*OFFSITE_USER/)).toBe(true);
  });
});

describe('preflight.sh: firewall, files, ports', () => {
  it('ufw: SKIP without root; WARN when inactive; FAIL when Postgres is open to everyone', () => {
    expect(line(box.run([], { STUB_UID: '1000' }).out, 'SKIP', /Firewall.*root/)).toBe(true);
    expect(logOf('ufw.log')).toBe('');
    expect(line(box.run().out, 'OK', /Firewall.*22.*80.*443/)).toBe(true);
    writeFileSync(join(box.root, 'ufw'), 'Status: inactive\n');
    expect(line(box.run().out, 'WARN', /Firewall.*не ввімкнено/)).toBe(true);
    writeFileSync(
      join(box.root, 'ufw'),
      'Status: active\n22/tcp ALLOW Anywhere\n80/tcp ALLOW Anywhere\n443/tcp ALLOW Anywhere\n5432/tcp ALLOW Anywhere\n',
    );
    const r = box.run();
    expect(line(r.out, 'FAIL', /Firewall.*5432/)).toBe(true);
    expect(r.code).toBe(1);
    expect(
      logOf('ufw.log')
        .trim()
        .split('\n')
        .every((l) => l === 'ufw status'),
    ).toBe(true);
  });

  it('APK directory: WARN when missing (UPGRADE step 3)', () => {
    rmSync(join(box.root, 'apk'), { recursive: true });
    const r = box.run();
    expect(line(r.out, 'WARN', /APK.*не існує/)).toBe(true);
    expect(r.out).toMatch(/UPGRADE_PLATFORM\.md, крок 3/);
  });

  it('ports: OK for node on 127.0.0.1:3000, FAIL when 3000 is open to the world, WARN for a foreign process', () => {
    expect(line(box.run().out, 'OK', /Порт 3000/)).toBe(true);
    writeFileSync(
      join(box.root, 'ss'),
      'LISTEN 0 511 0.0.0.0:3000 0.0.0.0:* users:(("node",pid=1,fd=1))\n',
    );
    expect(line(box.run().out, 'FAIL', /Порт 3000/)).toBe(true);
    writeFileSync(
      join(box.root, 'ss'),
      'LISTEN 0 511 127.0.0.1:3000 0.0.0.0:* users:(("python3",pid=1,fd=1))\n',
    );
    expect(line(box.run().out, 'WARN', /Порт 3000.*python3/)).toBe(true);
    writeFileSync(
      join(box.root, 'ss'),
      'LISTEN 0 511 127.0.0.1:3100 0.0.0.0:* users:(("node",pid=7,fd=1))\n',
    );
    const r = box.run();
    expect(line(r.out, 'OK', /Порт 3100.*node/)).toBe(true);
  });

  it('application version: the current release name is reported when found, SKIP otherwise', () => {
    const rel = join(box.root, 'app', 'releases', '20261208-120000-318fc3c');
    execFileSync('ln', ['-s', rel, join(box.root, 'app', 'current')]);
    expect(line(box.run().out, 'OK', /Версія.*20261208-120000-318fc3c/)).toBe(true);
    rmSync(join(box.root, 'app', 'current'));
    expect(line(box.run().out, 'SKIP', /Версія/)).toBe(true);
  });
});

describe('preflight.sh: --online', () => {
  it('OK for a Cloudflare 200 answer; the request is a plain GET to /api/health', () => {
    const r = box.run(['--online']);
    expect(line(r.out, 'OK', /Cloudflare.*200/)).toBe(true);
    expect(line(r.out, 'OK', /DNS/)).toBe(true);
    const calls = logOf('curl.log').trim().split('\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('https://display.itbells.app/api/health');
    expect(calls[0]).not.toMatch(/-X|--data|-d /);
  });

  it('WARN without Cloudflare headers, FAIL on a 502 and on a cached API answer, FAIL when DNS does not resolve', () => {
    writeFileSync(join(box.root, 'curl'), 'HTTP/2 200 \r\nserver: nginx\r\n\r\n');
    expect(line(box.run(['--online']).out, 'WARN', /Cloudflare.*cf-ray|Cloudflare.*не видно/)).toBe(
      true,
    );
    writeFileSync(join(box.root, 'curl'), 'HTTP/2 502 \r\nserver: cloudflare\r\ncf-ray: x\r\n\r\n');
    const bad = box.run(['--online']);
    expect(line(bad.out, 'FAIL', /Cloudflare.*502/)).toBe(true);
    expect(bad.code).toBe(1);
    writeFileSync(
      join(box.root, 'curl'),
      'HTTP/2 200 \r\nserver: cloudflare\r\ncf-ray: x\r\ncf-cache-status: HIT\r\n\r\n',
    );
    expect(line(box.run(['--online']).out, 'FAIL', /Cloudflare.*HIT/)).toBe(true);
    const dns = box.run(['--online'], { STUB_NO_DNS: '1' });
    expect(line(dns.out, 'FAIL', /DNS/)).toBe(true);
  });

  it('FAILs (not hangs) when curl cannot connect', () => {
    const r = box.run(['--online'], { STUB_CURL_EXIT: '7' });
    expect(line(r.out, 'FAIL', /Cloudflare.*(не вдалося|помилка)/)).toBe(true);
  });
});

describe('preflight.sh: --try-native', () => {
  it('as root it SKIPs and does not run npm', () => {
    const r = box.run(['--try-native'], { STUB_UID: '0' });
    expect(line(r.out, 'SKIP', /Нативні модулі.*root/)).toBe(true);
    expect(logOf('npm.log')).toBe('');
  });

  it('as a normal user it installs only inside the mktemp directory and removes it afterwards', () => {
    const r = box.run(['--try-native'], { STUB_UID: '1000' });
    expect(line(r.out, 'OK', /Нативні модулі.*argon2.*sharp/)).toBe(true);
    const calls = logOf('npm.log').trim().split('\n');
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c).toContain(`cwd=${box.tmp}/pf-native.`);
      expect(c).toContain(`HOME=${box.tmp}/pf-native.`);
    }
    expect(calls.join('\n')).toMatch(
      /install[^\n]*argon2[^\n]*sharp|install[^\n]*sharp[^\n]*argon2/,
    );
    expect(readdirSync(box.tmp)).toEqual([]);
    expect(existsSync(join(box.root, 'home', '.npm'))).toBe(false);
  });

  it('FAILs (and still cleans up) when the build fails or the module does not load', () => {
    const build = box.run(['--try-native'], { STUB_UID: '1000', STUB_NPM_EXIT: '1' });
    expect(line(build.out, 'FAIL', /Нативні модулі/)).toBe(true);
    expect(build.out).toMatch(/UPGRADE_PLATFORM\.md, крок 1/);
    expect(readdirSync(box.tmp)).toEqual([]);
    const load = box.run(['--try-native'], { STUB_UID: '1000', STUB_NODE_E_EXIT: '1' });
    expect(line(load.out, 'FAIL', /Нативні модулі/)).toBe(true);
    expect(readdirSync(box.tmp)).toEqual([]);
  });
});
