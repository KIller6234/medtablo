// The skeleton of the `<product>-demo` development tools: the guards (never in production, an explicit flag),
// the argument check, the refusal of a non-empty organization, the audit row and the exit codes. A product
// brings its seed and the words of its report; the rules cannot be forgotten in one of the copies.
import { createPrisma } from '../db.js';
import { assertSeedAllowed, SeedRefusal } from '../seed-guard.js';

export interface DemoCliOptions<R extends { seeded: boolean; entitled: boolean }> {
  /** The product code, e.g. `culture`: used in the messages and the audit action. */
  code: string;
  /** Throws `Refusal` for an organization that is not empty. */
  assertEmpty: (db: ReturnType<typeof createPrisma>, organizationId: string) => Promise<void>;
  isRefusal: (e: unknown) => boolean;
  seed: (db: ReturnType<typeof createPrisma>, organizationId: string, flag?: string) => Promise<R>;
  /** An optional `--<name> <value>` of the tool (e.g. `--mode higher`); the value must be one of `values`. */
  option?: { name: string; values: readonly string[] };
  /** Counters for the audit row. */
  counts: (r: R) => Record<string, number>;
  /** What was created, in words. */
  created: (r: R) => string;
  /** What to say when the organization already had data. */
  already: string;
}

const out = (text: string) => process.stdout.write(`${text}\n`);
const fail = (text: string) => process.stderr.write(`${text}\n`);

export async function runDemoCli<R extends { seeded: boolean; entitled: boolean }>(
  o: DemoCliOptions<R>,
): Promise<void> {
  const argv = process.argv.slice(2);
  const organizationId = argv.includes('--organization')
    ? argv[argv.indexOf('--organization') + 1]
    : undefined;
  try {
    assertSeedAllowed();
  } catch (err) {
    fail(err instanceof SeedRefusal ? err.message : 'refused');
    process.exit(4);
  }
  // Explicit, like db:seed on a database that already has organizations.
  if (!argv.includes('--force-dev') && process.env.SEED_ALLOW !== '1') {
    fail(
      `${o.code}-demo writes demo data: pass --force-dev (or set SEED_ALLOW=1) on a development database`,
    );
    process.exit(4);
  }
  const flagAt = o.option ? argv.indexOf(`--${o.option.name}`) : -1;
  const flag = flagAt >= 0 ? argv[flagAt + 1] : undefined;
  const rest = argv.filter(
    (a, i) => a !== '--force-dev' && !(flagAt >= 0 && (i === flagAt || i === flagAt + 1)),
  );
  const optionBad = o.option && flagAt >= 0 && !(flag && o.option.values.includes(flag));
  if (!organizationId || rest.length !== 2 || optionBad) {
    fail(
      `Usage: ${o.code}-demo --organization <organization id> --force-dev${
        o.option ? ` [--${o.option.name} ${o.option.values.join('|')}]` : ''
      }`,
    );
    process.exit(2);
  }
  const db = createPrisma();
  try {
    await o.assertEmpty(db, organizationId);
    const r = await o.seed(db, organizationId, flag);
    await db.auditLog.create({
      data: {
        actorType: 'system',
        actor: `${o.code}-demo`,
        organizationId,
        action: `${o.code}.demo-seed`,
        entity: 'organization',
        entityId: organizationId,
        after: o.counts(r),
      },
    });
    out(
      r.seeded
        ? `${o.code} demo: ${o.created(r)}${r.entitled ? '' : ` (the organization already has accesses: none was added, grant \`${o.code}\` in the superadmin)`}`
        : `${o.code} demo: ${o.already}`,
    );
  } catch (err) {
    if (o.isRefusal(err)) {
      fail((err as Error).message);
      process.exit(4);
    }
    fail(`${o.code} demo failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}
