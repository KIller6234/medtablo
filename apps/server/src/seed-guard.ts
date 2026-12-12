// The demo seed must never run against a production database (R1.5): it creates a known demo
// clinic and a known admin login. The check is made before any connection is opened.
export class SeedRefusal extends Error {}

export function assertSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.NODE_ENV?.trim().toLowerCase() === 'production') {
    throw new SeedRefusal(
      'db:seed refuses to run with NODE_ENV=production: it creates demo data and a known admin login. ' +
        'For a real clinic use create-organization (docs/CLI.md).\n' +
        'db:seed не працює з NODE_ENV=production: він створює демо-дані. ' +
        'Для справжнього закладу використайте create-organization (docs/CLI.md).',
    );
  }
}

/**
 * Second safety catch: NODE_ENV on a server is set by the unit, not by the env file, so the demo
 * seed also refuses a database that already holds an organization. `--force-dev` or SEED_ALLOW=1
 * lifts this for a development database only; in production they are ignored.
 */
export async function assertSeedTargetEmpty(
  db: { organization: { count(): PromiseLike<number> } },
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  assertSeedAllowed(env);
  if (argv.includes('--force-dev') || env.SEED_ALLOW === '1') return;
  if ((await db.organization.count()) > 0) {
    throw new SeedRefusal(
      'db:seed refuses a database that already has organizations (is this a server?). ' +
        'On a development database pass --force-dev or SEED_ALLOW=1.\n' +
        'db:seed не працює з базою, де вже є заклади (чи це сервер?). Для бази розробки: --force-dev або SEED_ALLOW=1.',
    );
  }
}
