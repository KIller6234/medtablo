import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../deploy/${name}`, import.meta.url)), 'utf8');

/** Returns the body of the location whose header (after `location `) is exactly `header` (no nested braces). */
function locationBlock(conf: string, header: string): string {
  const esc = header.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const m = new RegExp(`^location ${esc}\\s+\\{([^}]*)\\}`, 'm').exec(conf);
  if (!m) throw new Error(`location ${header} not found`);
  return m[1] ?? '';
}

describe('deploy/nginx-site.conf /ws block', () => {
  const conf = read('nginx-site.conf');
  const ws = locationBlock(conf, '~ ^/ws(/|$)');

  it('upgrades to WebSocket over HTTP/1.1 without buffering', () => {
    expect(ws).toMatch(/^\s*proxy_http_version 1\.1;/m);
    expect(ws).toMatch(/^\s*proxy_set_header Upgrade \$http_upgrade;/m);
    expect(ws).toMatch(/^\s*proxy_set_header Connection "upgrade";/m);
    expect(ws).toMatch(/^\s*proxy_buffering off;/m);
  });

  it('idle timeouts exceed the 25 s tick but are far below the old 1 h', () => {
    for (const d of ['proxy_read_timeout', 'proxy_send_timeout']) {
      const m = new RegExp(`^\\s*${d} (\\d+)s;`, 'm').exec(ws);
      expect(m, d).not.toBeNull();
      const sec = Number(m?.[1]);
      expect(sec).toBeGreaterThanOrEqual(60);
      expect(sec).toBeLessThanOrEqual(180);
    }
    expect(ws).not.toMatch(/\b1h\b/);
  });

  it('sets slow-header protection and passes only $remote_addr as XFF', () => {
    expect(conf).toMatch(/^client_header_timeout \d+s;/m);
    expect(conf).toMatch(/^client_body_timeout \d+s;/m);
    expect(ws).toMatch(/proxy_set_header X-Forwarded-For \$remote_addr;/);
    expect(ws).not.toMatch(/\$proxy_add_x_forwarded_for/);
  });

  it('does not enable nginx real_ip (the app trusts CF-Connecting-IP itself)', () => {
    expect(conf).not.toMatch(/^\s*(set_real_ip_from|real_ip_header)/m);
  });

  it('/api/ block: XFF is $remote_addr only, with connect/send timeouts', () => {
    const api = locationBlock(conf, '/api/');
    expect(api).toMatch(/proxy_set_header X-Forwarded-For \$remote_addr;/);
    expect(api).not.toMatch(/\$proxy_add_x_forwarded_for/);
    expect(api).toMatch(/^\s*proxy_connect_timeout \d+s;/m);
    expect(api).toMatch(/^\s*proxy_send_timeout \d+s;/m);
  });

  it('logo block keeps the route CSP (sandbox) and the other security headers', () => {
    const logo = locationBlock(conf, '^~ /api/player/logo/');
    expect(logo).toMatch(
      /add_header Content-Security-Policy "default-src 'none'; sandbox" always;/,
    );
    for (const h of [
      'X-Content-Type-Options',
      'X-Frame-Options',
      'Referrer-Policy',
      'Strict-Transport-Security',
    ])
      expect(logo).toMatch(new RegExp(`add_header ${h} `));
    expect(logo).toMatch(/proxy_set_header X-Forwarded-For \$remote_addr;/);
    expect(logo).not.toMatch(/add_header Cache-Control/); // the route's immutable header passes through
  });

  it('documents the single-process requirement', () => {
    expect(conf).toMatch(/SINGLE PROCESS ONLY/);
  });
});

describe('deploy: service worker files are never cached', () => {
  const conf = read('nginx-site.conf');
  it.each(['/index.html', '/sw.js', '/sw-kill.js'])('nginx serves %s with no-cache', (p) => {
    expect(locationBlock(conf, `= ${p}`)).toMatch(/^\s*expires -1;/m);
  });
  it('the Cloudflare bypass rule names sw.js and sw-kill.js', () => {
    const cf = read('cloudflare.md');
    expect(cf).toMatch(/"\/sw\.js" "\/sw-kill\.js"/);
  });
  it('the kill-switch steps keep the backup out of the web root', () => {
    const readme = read('README.md');
    expect(readme).not.toMatch(/sw\.js\.bak/);
    expect(readme).toMatch(/\/var\/backups\/medtablo\/sw\.js\.orig/);
  });
});

describe('deploy process managers run a single instance', () => {
  it('PM2 config is not in cluster mode', () => {
    const pm2 = read('ecosystem.config.cjs').replace(/^\s*\/\/.*$/gm, '');
    expect(pm2).not.toMatch(/exec_mode\s*:\s*['"]cluster['"]/);
    expect(pm2).not.toMatch(/instances\s*:\s*(?!1\b)/);
  });

  it('cloudflare.md section 5 mentions the 25 s tick and one Node process', () => {
    const md = read('cloudflare.md');
    expect(md).toMatch(/25 с/);
    expect(md).toMatch(/ОДИН екземпляр/);
  });
});

describe('deploy: production mode cannot be overridden by the environment file', () => {
  const unit = read('medtablo.service');

  it('systemd sets NODE_ENV on the command line (EnvironmentFile overrides Environment=)', () => {
    expect(unit).toMatch(/^ExecStart=\/usr\/bin\/env NODE_ENV=production \/usr\/bin\/node /m);
  });

  it('PM2 sets NODE_ENV in its env block (real variables win over --env-file)', () => {
    expect(read('ecosystem.config.cjs')).toMatch(/env: \{ NODE_ENV: 'production' \}/);
  });

  it('the dev template does not set NODE_ENV and the README prod block has the secrets', () => {
    expect(read('../.env.example')).not.toMatch(/^NODE_ENV=/m);
    const readme = read('README.md');
    for (const name of ['QUEUE_KEY_SECRET', 'UKRAINEALARM_TOKEN'])
      expect(readme).toMatch(new RegExp(`^${name}=<`, 'm'));
  });
});

describe('deploy: a crash loop stays within the alert API budget (2 requests/min)', () => {
  it('systemd waits at least 30 s before a restart', () => {
    const m = /^RestartSec=(\d+)$/m.exec(read('medtablo.service'));
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(30);
  });

  it('PM2 waits at least 30 s before a restart', () => {
    const m = /restart_delay: (\d+),/.exec(read('ecosystem.config.cjs'));
    expect(Number(m?.[1])).toBeGreaterThanOrEqual(30_000);
  });
});

describe('the password reset tool of the server owner', () => {
  it('is built into the release, smoke-tested and the one the instruction names', () => {
    expect(read('../apps/server/build.mjs')).toContain(
      "'reset-password': 'src/reset-password-cli.ts'",
    );
    expect(read('../scripts/check-server-bundle.mjs')).toContain('reset-password.js');
    expect(read('README.md')).toContain('/opt/medtablo/current/apps/server/dist/reset-password.js');
    expect(read('README.md')).not.toContain('set-password.mjs');
  });
});

describe('the runbook for display.itbells.app (Ubuntu 24.04)', () => {
  const md = read('../docs/DEPLOY_DISPLAY.md');
  const blocks = [...md.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((m) => m[1] ?? '');

  it('every command block is valid bash', () => {
    expect(blocks.length).toBeGreaterThan(10);
    for (const block of blocks) execFileSync('bash', ['-n'], { input: block });
  });

  it('a prompt for a secret sits inside ( ... ), so pasted lines cannot answer it', () => {
    for (const block of blocks.filter((b) => /\bread\b[^\n]* -p /.test(b)))
      expect(block.startsWith('(\n')).toBe(true);
  });

  it('installs the compiler argon2 needs on Node 20', () => {
    expect(md).toMatch(/apt-get install [^\n]*build-essential python3/);
  });

  it('clones main (the GitHub default branch is not main) and takes PostgreSQL from the archive', () => {
    expect(md).toMatch(/git clone --branch main git@github\.com:/);
    expect(md).not.toMatch(/pgdg|jammy/);
  });

  it('writes the variables the production server needs', () => {
    for (const line of [
      'PUBLIC_URL=https://display.itbells.app',
      'CLOUDFLARE_MODE=true',
      'UKRAINEALARM_TOKEN=',
      'SESSION_SECRET=$session',
      'QUEUE_KEY_SECRET=$queue',
    ])
      expect(md.split('\n')).toContain(line);
  });

  it('includes nginx configuration only from a root-owned path', () => {
    expect(md).toContain('include /etc/nginx/medtablo-site.conf;');
    expect(md).not.toMatch(/include \/opt\//);
  });
});
