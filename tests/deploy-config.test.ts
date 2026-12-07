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
