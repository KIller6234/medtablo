// Server owner tool (ADR 0048): `platform:rotate-secrets` re-seals every secret of the platform
// settings with PLATFORM_SECRETS_KEY. During a rotation PLATFORM_SECRETS_KEY_PREVIOUS holds the old
// key. Prints counts and key names only, never a value.
import { loadConfig } from './config.js';
import { createPrisma } from './db.js';
import { createSecretBoxFor } from './platform/settings/factory.js';
import { rotateSecrets } from './platform/settings/service.js';

if (process.argv.length > 2) {
  console.error('Usage: platform-rotate-secrets   (keys come from the environment)');
  process.exit(2);
}

try {
  const config = loadConfig();
  const box = createSecretBoxFor(config);
  if (!box) {
    console.error('PLATFORM_SECRETS_KEY is not set: nothing to rotate with.');
    process.exit(3);
  }
  const db = createPrisma();
  try {
    const r = await rotateSecrets(db, box);
    console.log(`Re-sealed: ${r.rotated}. Already on the current key: ${r.unchanged}.`);
    if (r.unreadable.length > 0) {
      console.log(
        `NOT readable with the keys given (enter them again in the superadmin): ${r.unreadable.join(', ')}`,
      );
      process.exitCode = 1;
    } else {
      console.log(
        'Every secret is on the current key: PLATFORM_SECRETS_KEY_PREVIOUS can be removed.',
      );
    }
  } finally {
    await db.$disconnect();
  }
} catch (err) {
  console.error('platform:rotate-secrets failed:', err instanceof Error ? err.message : 'unknown');
  process.exitCode = 1;
}
