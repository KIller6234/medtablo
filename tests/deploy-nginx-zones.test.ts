// R1.4c: nginx zones and deploy layout for ADR 0027 (superadmin /admin/, cabinet /organization/).
// Text checks only: nginx is not installed here, the fragment is verified on the server by the operator.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boardCsp, cspFor } from '../apps/server/src/security-headers.js';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const code = (text: string) => text.replace(/^\s*#.*$/gm, '');

const nginx = code(read('deploy/nginx-site.conf'));

/** The body of the first `location <head> { ... }` (no nested braces in this file). */
function block(head: string): string {
  const start = nginx.indexOf(`location ${head} {`);
  expect(start, `location ${head}`).toBeGreaterThanOrEqual(0);
  const end = nginx.indexOf('\n}', start);
  return nginx.slice(start, end);
}

const ZONES = [
  { base: '/admin', zone: 'superadmin' as const },
  { base: '/organization', zone: 'cabinet' as const },
];

describe('nginx-site.conf zones (ADR 0027)', () => {
  for (const { base, zone } of ZONES) {
    const heads = [`= ${base}/index.html`, `^~ ${base}/assets/`, `^~ ${base}/`];

    it(`${base}/ has its own try_files fallback to its own index.html`, () => {
      expect(block(`^~ ${base}/`)).toMatch(
        new RegExp(`try_files \\$uri \\$uri/ ${base}/index\\.html;`),
      );
      expect(nginx).toMatch(new RegExp(`location = ${base} \\{[^}]*return 301 ${base}/;`));
    });

    it(`${base}: every location repeats the zone CSP of security-headers.ts, noindex and COOP`, () => {
      for (const head of heads) {
        const b = block(head);
        expect(b, head).toContain(`add_header Content-Security-Policy "${cspFor(zone)}" always;`);
        expect(b, head).toContain('add_header X-Robots-Tag "noindex, nofollow, noarchive" always;');
        expect(b, head).toContain('add_header Cross-Origin-Opener-Policy "same-origin" always;');
        expect(b, head).toContain('add_header X-Frame-Options "DENY" always;');
        expect(b, head).toContain('add_header Strict-Transport-Security');
      }
    });

    it(`${base}: index.html is never cached, hashed assets are immutable`, () => {
      expect(block(`= ${base}/index.html`)).toContain(
        'add_header Cache-Control "no-store" always;',
      );
      expect(block(`^~ ${base}/assets/`)).toContain(
        'add_header Cache-Control "public, max-age=31536000, immutable" always;',
      );
      expect(block(`^~ ${base}/assets/`)).toContain('try_files $uri =404;');
    });
  }

  it('the redirect to the slash form does not depend on the Host header (absolute_redirect off)', () => {
    for (const { base } of ZONES) {
      expect(nginx).toMatch(
        new RegExp(`location = ${base} \\{ absolute_redirect off; return 301 ${base}/; \\}`),
      );
    }
  });

  it('the zone CSP has no unsafe-inline and no https: scheme source', () => {
    for (const { base, zone } of ZONES) {
      const csp = cspFor(zone);
      expect(csp).not.toContain('unsafe-inline');
      expect(csp).not.toContain('https:');
      const b = block(`^~ ${base}/`);
      const m = /Content-Security-Policy "([^"]+)"/.exec(b);
      const style = /style-src ([^;]+)/.exec(m?.[1] ?? '')?.[1];
      expect(style).toBe("'self'");
      expect(m?.[1]).toContain("frame-ancestors 'none'");
    }
  });

  it('the old cabinet layout is gone: no generic (admin/)?assets rule, no admin-only fallback', () => {
    expect(nginx).not.toMatch(/\(admin\/\)\?assets/);
    expect(nginx).toMatch(/location \^~ \/assets\/ \{/);
    expect(nginx).toMatch(/^location \/ \{ try_files \$uri \$uri\/ \/index\.html; \}$/m);
  });

  it('/api/platform keeps the backend CSP (not hidden) and has no second CSP from nginx', () => {
    const b = block('^~ /api/platform/');
    expect(b).not.toContain('proxy_hide_header Content-Security-Policy');
    expect(b).not.toContain('add_header Content-Security-Policy');
    expect(b).toContain('proxy_pass http://127.0.0.1:3000;');
    const apk = block('= /api/platform/apk/releases');
    expect(apk).not.toContain('proxy_hide_header Content-Security-Policy');
    expect(apk).not.toContain('add_header Content-Security-Policy');
    // The generic /api/ block is unchanged: it hides the backend CSP and inherits the server one.
    expect(block('/api/')).toContain('proxy_hide_header Content-Security-Policy;');
  });

  it('/ws and the board root are untouched', () => {
    expect(block('~ ^/ws(/|$)')).toContain('proxy_set_header Upgrade $http_upgrade;');
  });

  it('the board CSP (server level and ^~ /assets/) is boardCsp() of the server: no unsafe-inline, no https:', () => {
    const line = `add_header Content-Security-Policy "${boardCsp()}" always;`;
    // server level (outside any location) and the immutable assets of the board
    expect(nginx.split('\n')).toContain(line);
    expect(block('^~ /assets/')).toContain(line);
    for (const m of nginx.matchAll(/add_header Content-Security-Policy "([^"]+)" always;/g)) {
      const csp = m[1]!;
      if (csp.startsWith("default-src 'none'")) continue; // the logo sandbox
      expect(csp, csp).not.toContain('unsafe-inline');
      // `frame-src https:` (ADR 0029) is the only https: source, and only in the board policy.
      expect(csp.replace('frame-src https:', ''), csp).not.toContain('https:');
      if (csp.includes('frame-src')) expect(csp, csp).toBe(boardCsp());
    }
  });
});

describe('deploy.sh layout and base check', () => {
  const sh = read('deploy/deploy.sh');

  it('copies both builds and checks both index.html files', () => {
    const c = code(sh);
    expect(c).toContain('"$building/www/$SUPERADMIN_DIR/index.html"');
    expect(c).toContain('"$building/www/$CABINET_DIR/index.html"');
    expect(c).toMatch(
      /assert_base "\$building\/www\/\$SUPERADMIN_DIR\/index\.html" "\/\$SUPERADMIN_DIR\/"/,
    );
    expect(c).toMatch(/assert_base "\$building\/www\/\$CABINET_DIR\/index\.html" "\$ADMIN_BASE"/);
  });

  it('derives VITE_CABINET_BASE_PATH from ADMIN_BASE and passes it to the build', () => {
    const c = code(sh);
    expect(c).toMatch(/VITE_CABINET_BASE_PATH="\$\{ADMIN_BASE%\/\}"/);
    expect(c).toMatch(/VITE_CABINET_BASE_PATH="\$VITE_CABINET_BASE_PATH" npm run build/);
  });

  it('refuses an ADMIN_BASE other than the one the nginx fragment is bound to', () => {
    expect(code(sh)).toMatch(/\[ "\$ADMIN_BASE" = "\/\$CABINET_DIR\/" \][\s\\]*\|\| die/);
  });

  it('rollback warns when the previous release has no cabinet directory', () => {
    expect(code(sh)).toMatch(/\$REL_DIR\/\$prev\/www\/\$CABINET_DIR\/index\.html/);
  });

  it('assert_base accepts a build under its base and refuses another one', () => {
    const fn = /^assert_base\(\) \{[\s\S]*?^\}$/m.exec(sh)?.[0];
    expect(fn).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), 'assert-base-'));
    try {
      const good = join(dir, 'good.html');
      const bad = join(dir, 'bad.html');
      writeFileSync(
        good,
        '<script type="module" src="/organization/assets/index-AAA.js"></script>',
      );
      writeFileSync(bad, '<script type="module" src="/assets/index-AAA.js"></script>');
      const run = (file: string, prefix: string) => {
        try {
          execFileSync('bash', [
            '-c',
            `die() { echo "$*" >&2; exit 1; }\n${fn}\nassert_base "$1" "$2"`,
            'x',
            file,
            prefix,
          ]);
          return 0;
        } catch {
          return 1;
        }
      };
      expect(run(good, '/organization/')).toBe(0);
      expect(run(good, '/admin/')).toBe(1);
      expect(run(bad, '/organization/')).toBe(1);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
