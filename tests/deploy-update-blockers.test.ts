import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const code = (text: string) => text.replace(/^\s*#.*$/gm, '');

describe('R1.12: Node 22', () => {
  it('root package.json requires Node >= 22 and no workspace contradicts it', () => {
    const root = JSON.parse(read('package.json')) as { engines?: { node?: string } };
    expect(root.engines?.node).toBe('>=22');
    const server = JSON.parse(read('apps/server/package.json')) as { engines?: { node?: string } };
    if (server.engines?.node) expect(server.engines.node).toBe('>=22');
  });

  it('the Node check applies to deploy and --dry-run but not to --rollback', () => {
    const sh = code(read('deploy/deploy.sh'));
    const m = /if \[ "\$mode" != "rollback" \]; then([\s\S]*?)\n {2}fi\n/.exec(sh);
    expect(m, 'guarded block').not.toBeNull();
    expect(m?.[1]).toMatch(/-ge 22\b/);
    // The guarded check must come before the dry-run branch, and no unguarded check may remain.
    expect(sh.indexOf('-ge 22')).toBeLessThan(sh.indexOf('"$dry_run" = 1'));
    expect(sh.match(/-ge 22/g)).toHaveLength(1);
  });

  it('deploy.sh checks for Node 22', () => {
    const sh = code(read('deploy/deploy.sh'));
    expect(sh).toMatch(/-ge 22\b/);
    expect(sh).toMatch(/Node\.js 22/);
    expect(sh).not.toMatch(/Node\.js 20/);
  });

  it('install docs use the NodeSource 22 setup script', () => {
    for (const f of ['deploy/README.md', 'docs/DEPLOY_DISPLAY.md']) {
      expect(read(f), f).toMatch(/setup_22\.x/);
      expect(read(f), f).not.toMatch(/setup_20\.x/);
    }
    expect(read('START.md')).toMatch(/Node\.js 22/);
  });
});

describe('R1.10: update blockers', () => {
  it('B2: deploy.sh copies the superadmin to www/admin/ and the cabinet to www/organization/ (ADR 0027)', () => {
    const sh = code(read('deploy/deploy.sh'));
    expect(sh).toMatch(/apps\/superadmin\/dist\/\." "\$building\/www\/\$SUPERADMIN_DIR\/"/);
    expect(sh).toMatch(/apps\/admin\/dist\/\." "\$building\/www\/\$CABINET_DIR\/"/);
    expect(sh).toMatch(/^SUPERADMIN_DIR="admin"$/m);
    expect(sh).toMatch(/^CABINET_DIR="organization"$/m);
    expect(sh).toMatch(/^ADMIN_BASE="\$\{ADMIN_BASE:-\/organization\/\}"$/m);
  });

  it('B3: the unit may write the APK directory', () => {
    expect(code(read('deploy/medtablo.service'))).toMatch(
      /^ReadWritePaths=\/var\/lib\/medtablo\/apk$/m,
    );
  });

  it('B4: every limit_req zone used in nginx-site.conf is declared in nginx-zones.conf (http level)', () => {
    const site = code(read('deploy/nginx-site.conf'));
    const zones = code(read('deploy/nginx-zones.conf'));
    const used = [...site.matchAll(/^\s*limit_req zone=(\w+)/gm)].map((m) => m[1]);
    expect(used).toContain('apk_upload');
    for (const z of used)
      expect(zones).toMatch(new RegExp(`^limit_req_zone \\S+ zone=${z}:\\d+m rate=\\S+;`, 'm'));
    expect(site).not.toMatch(/^\s*limit_req_zone/m); // not allowed inside server{}
  });
});
