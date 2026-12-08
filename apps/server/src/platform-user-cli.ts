// Server owner tool: `platform:create-user <email> <name> <role>`. The password comes from
// PLATFORM_USER_PASSWORD or a hidden prompt, never from an argument (visible in `ps` and the shell
// history). The TOTP secret is printed once.
import { createPrisma } from './db.js';
import { requirePlatformKey, readPlatformPassword, totpInstructions } from './platform/cli.js';
import { createPlatformUser } from './platform/create-user.js';

const [email, name, role, ...extra] = process.argv.slice(2);

if (!email || !name || !role || extra.length > 0) {
  console.error(
    'Usage: platform:create-user <email> <name> <owner|manager>\n' +
      'The password is asked for (or read from PLATFORM_USER_PASSWORD), never an argument.',
  );
  process.exit(2);
}

try {
  const key = requirePlatformKey();
  const password = await readPlatformPassword();
  const db = createPrisma();
  try {
    const user = await createPlatformUser(db, key, { email, name, role, password });
    console.log(
      [`Platform user ${user.email} created.`, ...totpInstructions(user.secret, user.uri)].join(
        '\n',
      ),
    );
  } finally {
    await db.$disconnect();
  }
} catch (err) {
  console.error('platform:create-user failed:', err instanceof Error ? err.message : 'unknown');
  process.exitCode = 1;
}
