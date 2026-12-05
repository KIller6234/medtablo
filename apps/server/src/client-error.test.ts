// The HTTP parse-failure handler logs the error code and nothing the peer sent (LOW4).
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeKit, type Kit } from './screens/test-kit.js';
import { listen } from './realtime/ws-test-kit.js';

let k: Kit;
let http: string;
beforeAll(async () => {
  k = await makeKit({ prefix: 'ce1', logLevel: 'trace' });
  ({ http } = await listen(k));
}, 600_000);
afterAll(async () => {
  await k.close();
}, 30_000);

const raw = (data: string) =>
  new Promise<string>((resolve) => {
    const { port } = new URL(http);
    let out = '';
    const s = connect({ host: '127.0.0.1', port: Number(port) }, () => s.write(data));
    s.on('data', (d) => (out += d.toString('latin1')));
    s.on('close', () => resolve(out));
    s.on('error', () => resolve(out));
  });

describe('clientError handling', () => {
  it('answers 400 like the default and logs only the code, never the peer bytes', async () => {
    k.logs.length = 0;
    const secret = 'Cookie: medtablo_sid=SECRET-VALUE-123';
    const out = await raw(`GE T / HTTP/1.1\\0\r\n${secret}\r\n\r\n`);
    expect(out).toMatch(/^HTTP\/1\.1 400 Bad Request/);
    expect(out).toContain('"statusCode":400');
    const lines = k.logs.filter((l) => l.includes('http client error'));
    expect(lines.length).toBe(1);
    const o = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(typeof o.code).toBe('string');
    expect(o.err).toBeUndefined();
    expect(k.logs.join('\n')).not.toContain('SECRET-VALUE-123');
    expect(k.logs.join('\n')).not.toContain('rawPacket');
  });
});
