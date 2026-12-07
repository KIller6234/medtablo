// An API server of the spec's own, on the stack's database, pointed at the LOCAL fake of
// api.ukrainealarm.com (API v3, apps/server/src/alerts/fake-upstream.ts). Never the real service: the base
// URL is the fake, the token is the fake's. Development mode (the host rule of production does
// not apply), `UKRAINEALARM_API_BASE_ALLOW_CUSTOM` is set anyway so the spec also works against a build
// that starts in production mode.
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  startFakeUpstream,
  type FakeUpstream,
} from '../../apps/server/src/alerts/fake-upstream.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOST = '127.0.0.1';

export interface AlertsApi {
  /** `http://127.0.0.1:<port>`: the API and (as PUBLIC_URL) the Origin of its admin calls. */
  url: string;
  fake: FakeUpstream;
  stop(): Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, HOST, () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export async function startAlertsApi(): Promise<AlertsApi> {
  const fake = await startFakeUpstream();
  const port = await freePort();
  const url = `http://${HOST}:${port}`;
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/index.ts'],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: 'development',
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        LOG_LEVEL: 'warn',
        PORT: String(port),
        HOST,
        PUBLIC_URL: url,
        CORS_ORIGINS: url,
        SESSION_SECRET: 'e2e-alerts-api-secret-e2e-alerts-api-secret-0123456789',
        UKRAINEALARM_TOKEN: fake.state.token,
        UKRAINEALARM_API_BASE: fake.url,
        UKRAINEALARM_API_BASE_ALLOW_CUSTOM: 'true',
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const kill = setTimeout(() => child.kill('SIGKILL'), 8_000);
        child.once('exit', () => {
          clearTimeout(kill);
          resolve();
        });
        child.kill('SIGTERM');
      });
    }
    await fake.close();
  };
  const deadline = Date.now() + 60_000;
  try {
    for (;;) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error('alerts API exited');
      try {
        const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_500) });
        if (r.status < 500) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error('alerts API did not start');
      await new Promise((r) => setTimeout(r, 200));
    }
  } catch (err) {
    await stop();
    throw err;
  }
  return { url, fake, stop };
}
