// Run through tsx by the E2E global setup: demo organization (floors 1-3, languages, admin) with
// NO doctors, so the test has to fill the schedule through the Excel import.
import { createPrisma } from '../../apps/server/src/db.js';
import { DEMO_ORG_ID, seedDatabase } from '../../apps/server/src/seed.js';

const db = createPrisma();
try {
  await seedDatabase(db, { adminPassword: process.env.SEED_ADMIN_PASSWORD });
  await db.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  // The board speaks Ukrainian only in the specs (the demo seed rotates uk/en, which would make
  // every Ukrainian assertion depend on the moment); the languages spec sets its own rotation.
  await db.settings.updateMany({
    where: { organizationId: DEMO_ORG_ID },
    data: { langRotation: { langs: ['uk'], seconds: 15 } },
  });
} finally {
  await db.$disconnect();
}
