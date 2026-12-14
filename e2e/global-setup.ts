import { removeProdPlayerBuild } from './support/prod-board.js';
import { startStack } from './support/stack.js';

// Starts the temporary stack and publishes its URLs to the test workers through the environment.
// The returned function is the teardown: it stops every process and deletes the database.
export default async function globalSetup(): Promise<() => Promise<void>> {
  const stack = await startStack();
  process.env.E2E_ADMIN_URL = stack.adminUrl;
  process.env.E2E_PLAYER_URL = stack.playerUrl;
  process.env.E2E_SUPERADMIN_URL = stack.superadminUrl;
  process.env.E2E_CABINET_URL = stack.cabinetUrl;
  process.env.E2E_PLATFORM_URL = stack.platformUrl;
  process.env.E2E_API_URL = stack.apiUrl;
  process.env.E2E_DATABASE_URL = stack.databaseUrl;
  return async () => {
    removeProdPlayerBuild();
    await stack.stop();
  };
}
