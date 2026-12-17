// Server owner tool (R2.4, docs/CLI.md): `npm run migrate-existing-org -w apps/server -- --org <id|slug> --dry-run`.
// Production: `NODE_ENV=production node --env-file=/etc/medtablo/medtablo.env dist/migrate-existing-org.js ...`.
// Arguments are parsed once, inside `runCli` (exit 2 with the usage on a bad line).
import { createPrisma } from './db.js';
import { runCli } from './migrate-existing-org-core.js';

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
} catch (err) {
  // Only the error class: a driver message may carry a host or a password.
  console.error(`migrate-existing-org failed: ${err instanceof Error ? err.name : 'unknown'}`);
  process.exitCode = 1;
}
