// Development tool: `npm run sport-demo -w @medtablo/server -- --organization <id>` fills an existing
// organization with a demo club (venues, sections, sessions) and gives it the product `sport`.
import { createPrisma } from './db.js';
import { assertDemoTargetEmpty, DemoTargetRefusal, seedSportDemo } from './sport/demo-seed.js';
import { assertSeedAllowed, SeedRefusal } from './seed-guard.js';

const out = (text: string) => process.stdout.write(`${text}\n`);
const fail = (text: string) => process.stderr.write(`${text}\n`);

const USAGE = 'Usage: sport-demo --organization <organization id> --force-dev';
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
    'sport-demo writes demo data: pass --force-dev (or set SEED_ALLOW=1) on a development database',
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
  await assertDemoTargetEmpty(db, organizationId);
  const r = await seedSportDemo(db, organizationId);
  await db.auditLog.create({
    data: {
      actorType: 'system',
      actor: 'sport-demo',
      organizationId,
      action: 'sport.demo-seed',
      entity: 'organization',
      entityId: organizationId,
      after: { venues: r.venues, sections: r.sections, sessions: r.sessions },
    },
  });
  out(
    r.seeded
      ? `sport demo: ${r.venues} venues, ${r.sections} sections, ${r.sessions} sessions${r.entitled ? '' : ' (the organization already has accesses: none was added, grant `sport` in the superadmin)'}`
      : 'sport demo: the organization already has venues, nothing changed',
  );
} catch (err) {
  if (err instanceof DemoTargetRefusal) {
    fail(err.message);
    process.exit(4);
  }
  fail(`sport demo failed: ${err instanceof Error ? err.message : 'unknown error'}`);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
