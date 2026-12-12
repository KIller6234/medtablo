// Server owner tool (R1.5, docs/CLI.md): `npm run create-organization -- --name <name> --admin-email <email> [--slug <slug>]`.
// Production: `node --env-file=/etc/medtablo/medtablo.env dist/create-organization.js ...`.
// The link goes to the console and nowhere else: not to a log file, not to the journal.
import { loadConfig } from './config.js';
import {
  createOrganization,
  OrganizationRefusal,
  parseArgs,
  USAGE,
} from './create-organization-core.js';
import { createPrisma } from './db.js';
import { isTransactionConflict } from './tx-errors.js';
import { cabinetLink } from './mail/index.js';

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`${err instanceof Error ? err.message : 'Invalid arguments'}\n${USAGE}`);
  process.exit(2);
}

try {
  const { publicUrl } = loadConfig(process.env);
  if (!publicUrl) throw new Error('Set PUBLIC_URL first: there is no address for the link');
  const db = createPrisma();
  try {
    const made = await createOrganization(db, args);
    console.log(
      [
        `Заклад «${args.name}» створено (порожній: без поверхів, лікарів і екранів).`,
        `Запрошення для ${args.adminEmail} (роль «власник») дійсне до ${made.expiresAt.toISOString()} і спрацює один раз.`,
        'Посилання показується лише тут: скопіюйте його й передайте власнику.',
        '',
        `  ${cabinetLink(publicUrl, 'invite', made.token)}`,
      ].join('\n'),
    );
  } finally {
    await db.$disconnect();
  }
} catch (err) {
  if (err instanceof OrganizationRefusal) {
    console.error(err.message);
    process.exitCode = 3;
  } else {
    console.error('create-organization failed:', err instanceof Error ? err.message : 'unknown');
    if (isTransactionConflict(err)) console.error('Спробуйте ще раз / Try again.');
    process.exitCode = 1;
  }
}
