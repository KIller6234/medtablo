import { createPrisma } from './db.js';
import { seedDatabase } from './seed.js';
import { assertSeedAllowed, assertSeedTargetEmpty, SeedRefusal } from './seed-guard.js';

try {
  // Before any connection: a refused run never touches the database.
  assertSeedAllowed();
} catch (err) {
  console.error(err instanceof SeedRefusal ? err.message : 'seed refused');
  process.exit(4);
}

const db = createPrisma();
try {
  await assertSeedTargetEmpty(db);
  await seedDatabase(db, { adminPassword: process.env.SEED_ADMIN_PASSWORD });
  console.log('seed: done');
} catch (err) {
  if (err instanceof SeedRefusal) {
    console.error(err.message);
    process.exitCode = 4;
  } else {
    // Print only the message: never dump env or the password.
    console.error('seed failed:', err instanceof Error ? err.message : 'unknown error');
    process.exitCode = 1;
  }
} finally {
  await db.$disconnect();
}
