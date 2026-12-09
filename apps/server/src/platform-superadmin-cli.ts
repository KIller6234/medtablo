// Server owner tool: `npm run create-superadmin -- --email <email> [--force]` (ADR 0023). The link is
// printed to the console and nowhere else: not to a log file, not to the journal.
import { createPrisma } from './db.js';
import { requirePlatformKey } from './platform/cli.js';
import {
  parseArgs,
  issueSuperadminSetup,
  SuperadminRefusal,
  USAGE,
} from './platform/setup/issue.js';
import { setupLink, setupPageUrl } from './platform/setup/link.js';

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`${err instanceof Error ? err.message : 'Invalid arguments'}\n${USAGE}`);
  process.exit(2);
}

try {
  requirePlatformKey();
  const page = setupPageUrl();
  const db = createPrisma();
  try {
    const issued = await issueSuperadminSetup(db, args);
    console.log(
      [
        `Суперадмін ${issued.email}: ${issued.reissued ? 'нове посилання видано' : 'створено'}.`,
        `Посилання дійсне 30 хв, до ${issued.expiresAt.toISOString()}, і спрацює один раз.`,
        'Воно показується лише тут: скопіюйте й відкрийте його, щоб задати пароль і TOTP.',
        '',
        `  ${setupLink(page, issued.token)}`,
      ].join('\n'),
    );
  } finally {
    await db.$disconnect();
  }
} catch (err) {
  if (err instanceof SuperadminRefusal) {
    console.error(err.message);
    process.exitCode = 3;
  } else {
    console.error('create-superadmin failed:', err instanceof Error ? err.message : 'unknown');
    process.exitCode = 1;
  }
}
