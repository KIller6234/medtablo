// Server owner tool (R2.4, docs/CLI.md): `npm run migrate-existing-org -w apps/server -- --org <id|slug> --dry-run`.
// Production: `NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env dist/migrate-existing-org.js ...`.
import { createPrisma } from './db.js';
import { parseArgs, runCli, USAGE } from './migrate-existing-org-core.js';

try {
  parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`${err instanceof Error ? err.message : 'Invalid arguments'}\n${USAGE}`);
  process.exit(2);
}

try {
  const db = createPrisma();
  try {
    process.exitCode = await runCli(process.argv.slice(2), process.env, db, {
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
  } finally {
    await db.$disconnect().catch(() => undefined);
  }
} catch {
  console.error('migrate-existing-org failed: no connection');
  process.exitCode = 1;
}
