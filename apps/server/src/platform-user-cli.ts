// Server owner tool: `platform:create-user <email> <name> <role>`. The password comes from
// PLATFORM_USER_PASSWORD or a hidden prompt, never from an argument (visible in `ps` and the shell
// history). The TOTP secret is printed once.
import { loadConfig } from './config.js';
import { createPrisma } from './db.js';
import { createPlatformUser } from './platform/create-user.js';
import { readNewPassword } from './users/read-password.js';

const [email, name, role, ...extra] = process.argv.slice(2);

if (!email || !name || !role || extra.length > 0) {
  console.error(
    'Usage: platform:create-user <email> <name> <owner|manager>\n' +
      'The password is asked for (or read from PLATFORM_USER_PASSWORD), never an argument.',
  );
  process.exit(2);
}

try {
  const config = loadConfig();
  if (!config.platformKeySecret || config.platformKeyIsEphemeral) {
    throw new Error('Set PLATFORM_KEY_SECRET first: the TOTP secret is encrypted with it');
  }
  const password =
    process.env.PLATFORM_USER_PASSWORD || (await readNewPassword(process.stdin, process.stderr));
  const db = createPrisma();
  try {
    const user = await createPlatformUser(db, config.platformKeySecret, {
      email,
      name,
      role,
      password,
    });
    console.log(
      [
        `Platform user ${user.email} created.`,
        'Add this to an authenticator app now: it is shown only once.',
        `  Secret: ${user.secret}`,
        `  URI:    ${user.uri}`,
      ].join('\n'),
    );
  } finally {
    await db.$disconnect();
  }
} catch (err) {
  console.error('platform:create-user failed:', err instanceof Error ? err.message : 'unknown');
  process.exitCode = 1;
}
