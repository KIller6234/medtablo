// Vitest globalSetup for the test database (ADR 0002).
// - DATABASE_URL_TEST set (CI): use it, embed nothing.
// - Otherwise, when the Prisma schema exists (task 1.2+) or MEDTABLO_TEST_DB=1:
//   start an ephemeral embedded-postgres on a free port, run `prisma migrate deploy`.
// - Otherwise do nothing, so `npm run check` needs no DB before Prisma is added.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const schema = path.join(root, 'apps/server/prisma/schema.prisma');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export default async function setup(): Promise<(() => Promise<void>) | void> {
  if (process.env.DATABASE_URL_TEST) {
    process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
    migrate();
    return;
  }
  if (!existsSync(schema) && process.env.MEDTABLO_TEST_DB !== '1') return;

  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(path.join(tmpdir(), 'medtablo-test-pg-'));
  const port = await freePort();
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    user: 'medtablo',
    password: 'medtablo',
    port,
    persistent: false,
    onLog: () => {},
    onError: (e) => console.error(String(e)),
  });
  const cleanup = async () => {
    try {
      await pg.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  try {
    await pg.initialise();
    await pg.start();
    await pg.createDatabase('medtablo_test');
    // Workers inherit process.env set here (simple and sufficient for forked workers).
    process.env.DATABASE_URL = `postgresql://medtablo:medtablo@127.0.0.1:${port}/medtablo_test`;
    migrate();
  } catch (err) {
    await cleanup().catch(() => {});
    throw err;
  }
  return cleanup;
}

function migrate(): void {
  if (!existsSync(schema)) return;
  // Run the Prisma CLI through node (no npx/.cmd shim), portable across OSes.
  const prismaCli = path.join(root, 'node_modules/prisma/build/index.js');
  execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy', '--schema', schema], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
}
