// deploy/nginx-fastpanel.conf: the nginx fragment for a site managed by FastPanel (included from the site's `.includes`).
// Text checks always run; `nginx -t` on a synthetic copy of the panel's server block runs when nginx is on the machine
// (PATH or the NGINX_BIN variable), otherwise the test is reported as skipped. Nothing here proves the real server accepts it.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boardCsp, cspFor, LOCKED_RESPONSE_CSP } from '../apps/server/src/security-headers.js';
import { APK_MAX_BYTES } from '../apps/server/src/apk/store.js';

const repoPath = (rel: string) => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const read = (rel: string) => readFileSync(repoPath(rel), 'utf8');
const code = (text: string) => text.replace(/^\s*#.*$/gm, '');

interface Loc {
  head: string;
  body: string;
}

/** Locations (no nested braces in these files) and the text left outside them (the server level). */
function parse(text: string): { locs: Loc[]; serverLevel: string } {
  const locs: Loc[] = [];
  const serverLevel = text.replace(/location\s+([^{]+?)\s*\{([^}]*)\}/g, (_m, head, body) => {
    locs.push({ head: String(head), body: String(body) });
    return '';
  });
  return { locs, serverLevel };
}

const fragment = code(read('deploy/nginx-fastpanel.conf'));
const site = code(read('deploy/nginx-site.conf'));
const { locs, serverLevel } = parse(fragment);
const siteParsed = parse(site);

const loc = (head: string): Loc => {
  const found = locs.find((l) => l.head === head);
  expect(found, `location ${head}`).toBeDefined();
  return found!;
};
const directives = (text: string): string[] =>
  text
    .split(/;\s*(?:\n|$)|\n/)
    .map((l) => l.trim().replace(/;$/, ''))
    .filter(Boolean);

const EXPECTED_HEADS = [
  '^~ /api/',
  '^~ /api/platform/',
  '= /api/support/tickets',
  '^~ /api/support/tickets/',
  '^~ /api/platform/support/tickets/',
  '^~ /api/player/logo/',
  '= /api/platform/apk/releases',
  '^~ /api/android/apk/',
  '= /widget.js',
  '^~ /widget/',
  '^~ /api/widget/',
  '= /ws',
  '^~ /ws/',
  '= /',
  '= /index.html',
  '= /sw.js',
  '= /sw-kill.js',
  '^~ /assets/',
  '= /admin',
  '= /admin/index.html',
  '^~ /admin/assets/',
  '^~ /admin/',
  '= /organization',
  '= /organization/index.html',
  '^~ /organization/assets/',
  '^~ /organization/',
];

const PROXY_HEADS = EXPECTED_HEADS.filter((h) => /api|ws|widget\/$/.test(h));
/** The only locations framed by other sites: no X-Frame-Options, the backend CSP (ADR 0040). */
const FRAMED_HEADS = ['^~ /widget/', '^~ /api/widget/'];
/** Proxied locations where the backend CSP is the only one. */
const BACKEND_CSP_HEADS = [
  '^~ /api/platform/',
  '^~ /api/platform/support/tickets/',
  '= /api/platform/apk/releases',
  ...FRAMED_HEADS,
];
const ZONES = [
  { base: '/admin', zone: 'superadmin' as const },
  { base: '/organization', zone: 'cabinet' as const },
];
const addHeaders = (body: string, name: string): string[] =>
  [...body.matchAll(new RegExp(`add_header ${name} "([^"]*)"`, 'g'))].map((m) => m[1]!);

describe('nginx-fastpanel.conf: nothing the panel already defines', () => {
  it('has no directive that would be a duplicate of the panel server block', () => {
    for (const bad of [
      /\bgzip\w*\b/,
      /^\s*location\s+\/\s*\{/m,
      /^\s*root\s/m,
      /\blisten\b/,
      /\bserver_name\b/,
      /\bssl_\w+/,
      /\bserver_tokens\b/,
      /\bclient_header_timeout\b/,
      /^\s*server\s*\{/m,
      /^\s*http\s*\{/m,
      /\bupstream\b/,
      /\blimit_req_zone\b/,
    ]) {
      expect(fragment, String(bad)).not.toMatch(bad);
    }
  });

  it('the server level has only `set $root_path` and the security add_header set', () => {
    const lines = directives(serverLevel);
    expect(lines).toContain('set $root_path /opt/medtablo/current/www');
    for (const l of lines) {
      expect(l, l).toMatch(
        /^(set \$root_path |add_header (Content-Security-Policy|X-Content-Type-Options|X-Frame-Options|Referrer-Policy|Strict-Transport-Security) )/,
      );
    }
  });

  it('has exactly the expected locations, each `=` or `^~` (never a bare prefix or a regex)', () => {
    expect(locs.map((l) => l.head)).toEqual(EXPECTED_HEADS);
    for (const l of locs) {
      expect(l.head, l.head).toMatch(/^(=|\^~) \//);
    }
  });
});

describe('nginx-fastpanel.conf: routes of the platform', () => {
  it('proxies the API and the WebSocket to Node.js with the same proxy headers as nginx-site.conf', () => {
    for (const head of PROXY_HEADS) {
      const b = loc(head).body;
      expect(b, head).toContain('proxy_pass http://127.0.0.1:3000;');
      expect(b, head).toContain('proxy_http_version 1.1;');
      expect(b, head).toContain('proxy_set_header Host $host;');
      expect(b, head).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
      expect(b, head).toContain('proxy_set_header X-Forwarded-Proto $scheme;');
      expect(b, head).not.toContain('$proxy_add_x_forwarded_for');
    }
  });

  it('WebSocket: upgrade headers, no buffering, 120 s timeouts, both `/ws` and `/ws/...`', () => {
    for (const head of ['= /ws', '^~ /ws/']) {
      const b = loc(head).body;
      expect(b, head).toContain('proxy_set_header Upgrade $http_upgrade;');
      expect(b, head).toContain('proxy_set_header Connection "upgrade";');
      expect(b, head).toContain('proxy_buffering off;');
      expect(b, head).toContain('proxy_read_timeout 120s;');
      expect(b, head).toContain('proxy_send_timeout 120s;');
      expect(b, head).toContain('proxy_hide_header Content-Security-Policy;');
    }
    expect(loc('= /ws').body).toBe(loc('^~ /ws/').body);
  });

  it('APK upload: only the exact path gets the big body, streamed, limited, long timeouts', () => {
    const b = loc('= /api/platform/apk/releases').body;
    const mib = APK_MAX_BYTES / (1024 * 1024);
    const limit = Number(/client_max_body_size (\d+)m;/.exec(b)?.[1]);
    expect(limit).toBeGreaterThan(mib); // room for the multipart-free raw body plus headers
    expect(limit).toBeLessThanOrEqual(100); // Cloudflare free plan passes at most 100 MB
    expect(b).toContain('proxy_request_buffering off;');
    expect(b).toContain('limit_req zone=apk_upload burst=2 nodelay;');
    expect(b).toContain('limit_req_status 429;');
    expect(b).toContain('client_body_timeout 60s;');
    expect(b).toContain('proxy_read_timeout 300s;');
    expect(b).toContain('proxy_send_timeout 300s;');
    // The zone is declared once, in deploy/nginx-zones.conf (http context), not here.
    expect(code(read('deploy/nginx-zones.conf'))).toContain('zone=apk_upload:1m rate=6r/m;');
    // Only the three support paths (ADR 0047) may exceed the 5m of the API, and only up to 9m.
    const SUPPORT_HEADS = [
      '= /api/support/tickets',
      '^~ /api/support/tickets/',
      '^~ /api/platform/support/tickets/',
    ];
    for (const l of locs) {
      const m = /client_max_body_size (\d+)m;/.exec(l.body);
      if (m && l.head !== '= /api/platform/apk/releases') {
        expect(Number(m[1]), l.head).toBeLessThanOrEqual(SUPPORT_HEADS.includes(l.head) ? 9 : 5);
      }
    }
    for (const head of SUPPORT_HEADS)
      expect(loc(head).body, head).toContain('client_max_body_size 9m;');
    for (const head of ['^~ /api/', '^~ /api/platform/']) {
      expect(loc(head).body, head).toContain('client_max_body_size 5m;');
    }
    expect(loc('^~ /api/player/logo/').body).toContain('client_max_body_size 5m;');
  });

  it('APK download: not buffered to disk, generous timeouts, and `^~` so a .apk name never hits the panel regex', () => {
    const b = loc('^~ /api/android/apk/').body;
    expect(b).toContain('proxy_buffering off;');
    expect(b).toContain('proxy_cache off;');
    expect(b).toContain('proxy_read_timeout 300s;');
    expect(b).toContain('send_timeout 300s;');
  });

  it('the board: root, index, service worker, kill switch; no cache; hashed assets immutable', () => {
    expect(loc('= /').body).toContain('try_files /index.html =404;');
    for (const head of ['= /', '= /index.html', '= /sw.js', '= /sw-kill.js']) {
      expect(loc(head).body, head).toContain('expires -1;');
      expect(loc(head).body, head).not.toContain('add_header'); // keeps the server-level security headers
    }
    const a = loc('^~ /assets/').body;
    expect(a).toContain('add_header Cache-Control "public, max-age=31536000, immutable" always;');
    expect(a).toContain('try_files $uri =404;');
  });

  for (const { base } of ZONES) {
    it(`${base}/: redirect to the slash form, own try_files fallback, no-store HTML, immutable assets`, () => {
      expect(loc(`= ${base}`).body).toContain(`absolute_redirect off; return 301 ${base}/;`);
      expect(loc(`^~ ${base}/`).body).toContain(`try_files $uri $uri/ ${base}/index.html;`);
      expect(loc(`= ${base}/index.html`).body).toContain(
        'add_header Cache-Control "no-store" always;',
      );
      expect(loc(`^~ ${base}/assets/`).body).toContain(
        'add_header Cache-Control "public, max-age=31536000, immutable" always;',
      );
      expect(loc(`^~ ${base}/assets/`).body).toContain('try_files $uri =404;');
    });
  }
});

describe('nginx-fastpanel.conf: security headers and one CSP per response', () => {
  it('server level and ^~ /assets/ carry exactly boardCsp()', () => {
    expect(addHeaders(serverLevel, 'Content-Security-Policy')).toEqual([boardCsp()]);
    expect(addHeaders(loc('^~ /assets/').body, 'Content-Security-Policy')).toEqual([boardCsp()]);
  });

  for (const { base, zone } of ZONES) {
    it(`${base}: every location repeats the ${zone} CSP of security-headers.ts, noindex and COOP`, () => {
      for (const head of [`= ${base}/index.html`, `^~ ${base}/assets/`, `^~ ${base}/`]) {
        const b = loc(head).body;
        expect(addHeaders(b, 'Content-Security-Policy'), head).toEqual([cspFor(zone)]);
        expect(b, head).toContain('add_header X-Robots-Tag "noindex, nofollow, noarchive" always;');
        expect(b, head).toContain('add_header Cross-Origin-Opener-Policy "same-origin" always;');
        expect(b, head).toContain('add_header X-Frame-Options "DENY" always;');
        expect(b, head).toContain('add_header X-Content-Type-Options "nosniff" always;');
        expect(b, head).toContain('add_header Referrer-Policy "no-referrer" always;');
        expect(b, head).toContain(
          'add_header Strict-Transport-Security "max-age=15552000; includeSubDomains" always;',
        );
      }
    });
  }

  it('no CSP source has unsafe-inline or an https: scheme (except `frame-src https:` of the board and the locked logo response)', () => {
    for (const m of fragment.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)) {
      const csp = m[1]!;
      if (csp === LOCKED_RESPONSE_CSP) continue;
      expect(csp).not.toContain('unsafe-inline');
      // `frame-src https:` (ADR 0029) is the only https: source, and only in the board policy.
      expect(csp.replace('frame-src https:', '')).not.toContain('https:');
      if (csp.includes('frame-src')) expect(csp).toBe(boardCsp());
      expect(csp).toContain("frame-ancestors 'none'");
    }
    expect(loc('^~ /api/player/logo/').body).toContain(
      `add_header Content-Security-Policy "${LOCKED_RESPONSE_CSP}" always;`,
    );
  });

  it('every answer carries exactly ONE Content-Security-Policy (nginx + hidden/forwarded backend copy)', () => {
    const serverCsp = addHeaders(serverLevel, 'Content-Security-Policy').length;
    for (const l of locs) {
      const own = addHeaders(l.body, 'Content-Security-Policy').length;
      expect(own, l.head).toBeLessThanOrEqual(1);
      // add_header in a location cancels the inherited ones: the server-level CSP applies only without any add_header.
      const fromNginx = /add_header /.test(l.body) ? own : serverCsp;
      if (/proxy_pass/.test(l.body)) {
        const backend = /proxy_hide_header Content-Security-Policy;/.test(l.body) ? 0 : 1;
        // The only proxied locations that let the backend CSP through are the platform API ones, with no nginx CSP.
        if (backend === 1) {
          expect(BACKEND_CSP_HEADS, l.head).toContain(l.head);
          expect(fromNginx, l.head).toBe(0);
        }
        expect(fromNginx + backend, l.head).toBe(1);
      } else if (l.head.startsWith('=') && /return 301/.test(l.body)) {
        continue; // a redirect has no document; it still carries the server-level CSP
      } else {
        expect(fromNginx, l.head).toBe(1);
      }
    }
  });

  it('the nginx-set security headers are hidden from the backend wherever nginx sets them', () => {
    for (const head of PROXY_HEADS) {
      const b = loc(head).body;
      for (const h of [
        'Strict-Transport-Security',
        'X-Content-Type-Options',
        'X-Frame-Options',
        'Referrer-Policy',
      ]) {
        expect(b, `${head} ${h}`).toContain(`proxy_hide_header ${h};`);
      }
    }
  });

  it('locations with their own add_header repeat the whole security set (add_header cancels the inherited ones)', () => {
    for (const l of locs) {
      if (!/add_header /.test(l.body)) continue;
      for (const h of [
        'X-Content-Type-Options',
        'X-Frame-Options',
        'Referrer-Policy',
        'Strict-Transport-Security',
      ]) {
        if (h === 'X-Frame-Options' && FRAMED_HEADS.includes(l.head)) continue;
        expect(l.body, `${l.head} ${h}`).toContain(`add_header ${h} `);
      }
    }
  });
});

describe('nginx-fastpanel.conf: the website widget (ADR 0040)', () => {
  it('the page and its data may be framed: no X-Frame-Options, no nginx CSP, the backend one kept', () => {
    for (const head of FRAMED_HEADS) {
      const b = loc(head).body;
      expect(b, head).not.toContain('add_header X-Frame-Options');
      expect(b, head).toContain('proxy_hide_header X-Frame-Options;');
      expect(b, head).not.toContain('Content-Security-Policy');
      expect(b, head).toContain('limit_req zone=widget burst=40 nodelay;');
      expect(b, head).toContain('limit_req_status 429;');
    }
    expect(code(read('deploy/nginx-zones.conf'))).toContain('zone=widget:1m rate=30r/s;');
  });

  it('every other location that sets headers still denies framing', () => {
    for (const l of locs) {
      if (FRAMED_HEADS.includes(l.head) || !/add_header /.test(l.body)) continue;
      expect(l.body, l.head).toContain('add_header X-Frame-Options "DENY" always;');
    }
  });

  it('/widget.js is a static file: loadable cross-origin, short cache, nosniff', () => {
    const b = loc('= /widget.js').body;
    expect(b).not.toContain('proxy_pass');
    expect(b).toContain('try_files /widget.js =404;');
    expect(b).toContain('add_header Cross-Origin-Resource-Policy "cross-origin" always;');
    expect(b).toContain('add_header Cache-Control "public, max-age=300" always;');
    expect(b).toContain('add_header X-Content-Type-Options "nosniff" always;');
  });
});

describe('nginx-fastpanel.conf stays in step with nginx-site.conf', () => {
  const siteLoc = (head: string) => siteParsed.locs.find((l) => l.head === head);
  // The panel variant sets the client_* limits inside the locations; the plain-nginx file sets them at server level.
  const strip = (b: string) =>
    b
      .replace(/^\s*(client_max_body_size [59]m|client_body_timeout 15s|send_timeout 30s);\n/gm, '')
      .trim();

  it('the board assets and both zones are byte-identical (same CSP, caching, fallback)', () => {
    const heads = EXPECTED_HEADS.filter((h) => /assets|admin|organization/.test(h));
    for (const head of heads) {
      expect(siteLoc(head), `site ${head}`).toBeDefined();
      expect(loc(head).body, head).toBe(siteLoc(head)!.body);
    }
  });

  it('the proxied API locations differ only by the per-location limits', () => {
    const pairs: [string, string][] = [
      ['^~ /api/', '/api/'],
      ['^~ /api/platform/', '^~ /api/platform/'],
      ['= /api/support/tickets', '= /api/support/tickets'],
      ['^~ /api/support/tickets/', '^~ /api/support/tickets/'],
      ['^~ /api/platform/support/tickets/', '^~ /api/platform/support/tickets/'],
      ['^~ /api/player/logo/', '^~ /api/player/logo/'],
      ['= /api/platform/apk/releases', '= /api/platform/apk/releases'],
      ['^~ /api/android/apk/', '^~ /api/android/apk/'],
      ['= /widget.js', '= /widget.js'],
      ['^~ /widget/', '^~ /widget/'],
      ['^~ /api/widget/', '^~ /api/widget/'],
    ];
    for (const [mine, theirs] of pairs) {
      expect(strip(loc(mine).body), mine).toBe(strip(siteLoc(theirs)!.body));
    }
    expect(strip(loc('= /ws').body)).toBe(strip(siteLoc('~ ^/ws(/|$)')!.body));
  });
});

describe('docs describe the `.includes` way, not pasting into the main config', () => {
  const display = read('docs/DEPLOY_DISPLAY.md');
  const upgrade = read('docs/UPGRADE_PLATFORM.md');
  const step = (text: string, from: string, to: string) => {
    const start = text.indexOf(from);
    expect(start, from).toBeGreaterThanOrEqual(0);
    return text.slice(start, text.indexOf(to, start));
  };

  it('DEPLOY_DISPLAY step 8 installs nginx-fastpanel.conf and uses the site `.includes` with backup, nginx -t and rollback', () => {
    const s = step(display, '## 8. Сайт у FastPanel', '## 9. Перевірка');
    expect(s).toContain('deploy/nginx-fastpanel.conf');
    expect(s).toContain('/etc/nginx/medtablo-prod.conf');
    expect(s).toContain('.includes');
    expect(s).toContain('cp -a');
    expect(s).toContain('nginx -t && systemctl reload nginx');
    expect(s).toContain('curl -sI');
    expect(s).not.toContain('видалити всі наявні блоки `location`');
  });

  it('UPGRADE_PLATFORM steps 4 and 7 use the fragment from `.includes`', () => {
    const s4 = step(upgrade, '### Крок 4. nginx', '### Крок 5.');
    const s7 = step(upgrade, '### Крок 7.', '### Крок 8.');
    for (const s of [s4, s7]) {
      expect(s).toContain('medtablo-prod.conf');
      expect(s).toContain('.includes');
    }
    expect(s4).toContain('nginx-fastpanel.conf');
    expect(s4).not.toContain('medtablo-site.conf');
    expect(s7).not.toContain('medtablo-site.conf');
  });
});

// ---- nginx -t on a synthetic copy of the FastPanel server block -------------------------------------------------------
const nginxBin = ((): string | null => {
  const candidates = [process.env.NGINX_BIN, 'nginx'].filter((c): c is string => Boolean(c));
  for (const bin of candidates) {
    const r = spawnSync(bin, ['-v'], { encoding: 'utf8' });
    if (r.status === 0) return bin;
  }
  return null;
})();

/** Main config: the structure of PROD_SURVEY_2026-12-17 (panel's gzip, `location /` to Apache, static regex, include). */
function panelConfig(dir: string, includePath: string): string {
  return `
worker_processes 1;
pid ${dir}/nginx.pid;
error_log ${dir}/error.log;
events {}
http {
  access_log off;
  client_body_temp_path ${dir}/body; proxy_temp_path ${dir}/proxy; fastcgi_temp_path ${dir}/fcgi;
  uwsgi_temp_path ${dir}/uwsgi; scgi_temp_path ${dir}/scgi;
  # deploy/nginx-zones.conf is installed once per server into conf.d (http context)
  include ${repoPath('deploy/nginx-zones.conf')};
  server {
    listen 127.0.0.1:38080;
    server_name display.itbells.app;
    set $root_path /var/www/panel-default;
    root $root_path;
    gzip on;
    gzip_types text/css application/javascript;
    location ~* \\.(jpg|jpeg|png|gif|ico|css|js|svg|woff2?)$ { try_files $uri $uri/ @fallback; }
    location @fallback { proxy_pass http://127.0.0.1:81; }
    location / { proxy_pass http://127.0.0.1:81; }
    include ${includePath};
  }
}
`;
}

function nginxTest(includePath: string): { ok: boolean; output: string } {
  const dir = mkdtempSync(join(tmpdir(), 'nginx-fp-'));
  try {
    const conf = join(dir, 'nginx.conf');
    writeFileSync(conf, panelConfig(dir, includePath));
    const r = spawnSync(nginxBin!, ['-t', '-p', dir, '-c', conf], { encoding: 'utf8' });
    return { ok: r.status === 0, output: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

describe.skipIf(!nginxBin)(
  nginxBin
    ? `nginx -t with the FastPanel server block (${nginxBin})`
    : 'nginx -t with the FastPanel server block: SKIPPED, nginx is not installed (set NGINX_BIN or install nginx)',
  () => {
    it('accepts the panel server block plus nginx-fastpanel.conf', () => {
      const r = nginxTest(repoPath('deploy/nginx-fastpanel.conf'));
      expect(r.output).toContain('syntax is ok');
      expect(r.ok, r.output).toBe(true);
    });

    it('control: the plain-nginx nginx-site.conf is REJECTED in the same panel block (duplicate gzip / location)', () => {
      const r = nginxTest(repoPath('deploy/nginx-site.conf'));
      expect(r.ok).toBe(false);
      expect(r.output).toMatch(/duplicate/);
    });
  },
);
