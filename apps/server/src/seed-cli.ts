import { createPrisma } from './db.js';
import { seedDatabase } from './seed.js';

const db = createPrisma();
try {
  await seedDatabase(db, { adminPassword: process.env.SEED_ADMIN_PASSWORD });
  console.log('seed: done');
} catch (err) {
  // Print only the message: never dump env or the password.
  console.error('seed failed:', err instanceof Error ? err.message : 'unknown error');
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
