// Development tool: `npm run education-demo -w @medtablo/server -- --organization <id>` fills an existing
// organization with a demo school (groups, bells, timetable) and gives it the product `education`.
import { createPrisma } from './db.js';
import { seedEducationDemo } from './education/demo-seed.js';
import { assertSeedAllowed, SeedRefusal } from './seed-guard.js';

const out = (text: string) => process.stdout.write(`${text}\n`);
const fail = (text: string) => process.stderr.write(`${text}\n`);

const USAGE = 'Usage: education-demo --organization <organization id> --force-dev';
const argv = process.argv.slice(2);
const organizationId = argv.includes('--organization')
  ? argv[argv.indexOf('--organization') + 1]
  : undefined;

try {
  assertSeedAllowed();
} catch (err) {
  fail(err instanceof SeedRefusal ? err.message : 'refused');
  process.exit(4);
}
// Explicit, like db:seed on a database that already has organizations.
if (!argv.includes('--force-dev') && process.env.SEED_ALLOW !== '1') {
  fail(
    'education-demo writes demo data: pass --force-dev (or set SEED_ALLOW=1) on a development database',
  );
  process.exit(4);
}
const rest = argv.filter((a) => a !== '--force-dev');
if (!organizationId || rest.length !== 2) {
  fail(USAGE);
  process.exit(2);
}

const db = createPrisma();
try {
  const r = await seedEducationDemo(db, organizationId);
  out(
    r.seeded
      ? `education demo: ${r.groups} groups, ${r.lessons} lessons${r.entitled ? '' : ' (the organization already has accesses: none was added, grant `education` in the superadmin)'}`
      : 'education demo: the organization already has groups, nothing changed',
  );
} catch (err) {
  fail(`education demo failed: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
