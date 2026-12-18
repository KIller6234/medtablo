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

describe('stage 1 acceptance findings (deploy)', () => {
  it('deploy.sh passes both zone prefixes to the build for the player service worker', () => {
    const sh = code(read('deploy/deploy.sh'));
    expect(sh).toMatch(/^SUPERADMIN_BASE_PATH="\/admin"$/m);
    expect(sh).toMatch(/^VITE_SUPERADMIN_BASE_PATH="\$SUPERADMIN_BASE_PATH"$/m);
    const build = /env -u NODE_ENV ADMIN_BASE=[^\n]*\\\n[^\n]*npm run build/.exec(sh)?.[0] ?? '';
    expect(build).toContain('VITE_SUPERADMIN_BASE_PATH="$VITE_SUPERADMIN_BASE_PATH"');
    expect(build).toContain('VITE_CABINET_BASE_PATH="$VITE_CABINET_BASE_PATH"');
  });

  it('README and cloudflare.md do not send the operator to a super. subdomain or a missing route', () => {
    for (const f of ['deploy/README.md', 'deploy/cloudflare.md', 'deploy/nginx-site.conf']) {
      const text = read(f);
      expect(text, f).not.toMatch(/super\.</);
      expect(text, f).not.toContain('/api/platform/auth/session');
    }
    expect(read('deploy/README.md')).toContain('/api/platform/auth/me');
  });

  it('the server unit hides the offsite key and config but keeps BACKUP_DIR readable', () => {
    const unit = code(read('deploy/medtablo.service'));
    const line = /^InaccessiblePaths=(.*)$/m.exec(unit);
    expect(line, 'InaccessiblePaths').not.toBeNull();
    const paths = (line?.[1] ?? '').split(/\s+/);
    expect(paths).toContain('/etc/medtablo/offsite');
    expect(paths).toContain('/etc/medtablo/offsite.env');
    expect(unit).not.toMatch(/InaccessiblePaths=.*(backups|BACKUP_DIR)/);
  });

  it('the backup unit is separate and does not hide the offsite paths', () => {
    const unit = code(read('deploy/medtablo-backup.service'));
    expect(unit).not.toMatch(/InaccessiblePaths/);
    expect(unit).toMatch(/^ReadWritePaths=\/var\/backups\/medtablo$/m);
  });
});

describe('deploy.sh: Prisma hints', () => {
  it('generates the client with --no-hints so the server build installs nothing from the network', () => {
    const sh = code(read('deploy/deploy.sh'));
    expect(sh).toMatch(/scripts\/prisma\.mjs generate --no-hints/);
  });
});
