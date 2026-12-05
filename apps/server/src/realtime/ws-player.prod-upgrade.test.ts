// Finding F3 in production without Cloudflare mode: the one-time "Cloudflare address" hook reads
// `req.ip`, which is undefined for a socket our upgrade layer destroyed. It must not throw.
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { makeKit, ORIGIN, type Kit } from '../screens/test-kit.js';
import { listen, sleep } from './ws-test-kit.js';

let k: Kit;
let port = 0;

beforeAll(async () => {
  const base = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'info', CORS_ORIGINS: ORIGIN });
  // Production flags only: the kit's database and secrets stay those of the test environment.
  k = await makeKit({
    prefix: 'wsprod',
    logLevel: 'info',
    app: { config: { ...base, isProduction: true, cloudflareMode: false } },
  });
  const { http } = await listen(k);
  port = Number(new URL(http).port);
}, 600_000);
afterAll(async () => {
  await k.close();
}, 30_000);

const upgrade = (target: string) =>
  `GET ${target} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
  `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;

const peer = (head: string) =>
  new Promise<void>((resolve) => {
    const s = connect({ host: '127.0.0.1', port }, () => s.write(head));
    s.on('error', () => undefined);
    s.on('close', () => resolve());
    setTimeout(() => (s.destroy(), resolve()), 500);
  });

describe('production without CLOUDFLARE_MODE', () => {
  it('50 hostile upgrades leave no level >= 50 line and no stack', async () => {
    expect(k.app.log.level).toBe('info');
    k.logs.length = 0;
    const targets = ['/api/health', '/ws/player/%zz', '/ws/player/', '/nonexistent', '//ws/player'];
    await Promise.all(Array.from({ length: 50 }, (_, i) => peer(upgrade(targets[i % 5]!))));
    await sleep(100);
    const bad = k.logs.filter((l) => {
      try {
        const o = JSON.parse(l) as { level: number; err?: unknown };
        return o.level >= 50 || o.err !== undefined || /TypeError|at .*\(/.test(l);
      } catch {
        return false;
      }
    });
    expect(bad.map((l) => l.slice(0, 200))).toEqual([]);
  });
});
