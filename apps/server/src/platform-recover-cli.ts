// Server owner tool: `platform:reset-user <email>` (new password and TOTP secret) and
// `platform:disable-user <email>`. Both sign the user out everywhere.
import { createPrisma } from './db.js';
import { requirePlatformKey, readPlatformPassword, totpInstructions } from './platform/cli.js';
import { disablePlatformUser, resetPlatformUser } from './platform/recover-user.js';

const [command, email, ...extra] = process.argv.slice(2);

if ((command !== 'reset' && command !== 'disable') || !email || extra.length > 0) {
  console.error(
    'Usage: platform-recover <reset|disable> <email>\n' +
      'reset asks for the new password (or reads PLATFORM_USER_PASSWORD), never an argument.',
  );
  process.exit(2);
}

try {
  const reset =
    command === 'reset'
      ? { key: requirePlatformKey(), password: await readPlatformPassword() }
      : undefined;
  const db = createPrisma();
  try {
    if (reset) {
      const user = await resetPlatformUser(db, reset.key, { email, password: reset.password });
      console.log(
        [
          `Platform user ${user.email} reset and enabled. All sessions are signed out.`,
          ...totpInstructions(user.secret, user.uri),
        ].join('\n'),
      );
    } else {
      const user = await disablePlatformUser(db, email);
      console.log(`Platform user ${user.email} disabled. All sessions are signed out.`);
    }
  } finally {
    await db.$disconnect();
  }
} catch (err) {
  console.error(`platform:${command}-user failed:`, err instanceof Error ? err.message : 'unknown');
  process.exitCode = 1;
}
