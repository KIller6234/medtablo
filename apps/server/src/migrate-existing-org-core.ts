// `migrate-existing-org` (R2.4, PLAN-PLATFORM P1.3): moves a clinic that existed BEFORE the
// platform (production v0.5: one organization with floors, doctors, screens and users, no branch,
// no access record) into the platform model. For every clinic WITHOUT any `medical` access it
//   1. makes the first branch when there is none (named like the clinic, ADR 0030) and gives it to
//      every floor and doctor that has no branch yet (the same rule as migration
//      20261215120100_floor_doctor_branch_backfill, which cannot do it for a clinic without a branch);
//   2. grants one `medical` access: active, no subscription, no end date (ADR 0017/0021);
//   3. writes one journal row (actorType system).
// Doctors, floors, screens, settings, languages and users are NOT changed: a fingerprint of those
// tables (every column except `branchId`) is taken before and after, and a difference rolls the
// whole run back. A clinic that already has any `medical` access (even a closed one) is skipped.
// The whole run is ONE serializable transaction: a failure in the middle changes nothing.
import { ORGANIZATION_LIMITS } from '@medtablo/shared';
import type { PrismaClient } from './db.js';
import { Prisma } from './generated/prisma/client.js';
import { ENTITLEMENT_OPTIONS, type EntitlementOption } from './platform/entitlements/check.js';
import { withConflictRetry, isTransactionConflict } from './tx-errors.js';

export const PRODUCT = 'medical';
export const ACTION = 'platform.migrate_existing_org';
const ACTOR = 'server-cli';
const REASON = 'Existing clinic moved to the platform model with migrate-existing-org (R2.4)';
const NOTE = 'Наявний заклад перенесено в модель платформи (без підписки)';

/** What a clinic gets when no limit is given: the pilot's values of the demo seed, raised to the usage. */
export const DEFAULT_LIMITS = { screens: 50, branches: 5, users: 50 } as const;
type LimitKind = keyof typeof DEFAULT_LIMITS;

export const USAGE =
  'Usage: migrate-existing-org (--org <id|slug|uuid> | --all) (--dry-run | --confirm)\n' +
  '         [--max-screens N] [--max-branches N] [--max-users N] [--options queue,widget,api,branding|none]\n' +
  'Переносить наявний заклад (без філій і доступу) у модель платформи: перша філія, доступ medical без підписки, запис у журнал.\n' +
  '--dry-run нічого не пише. --all вказується явно. Запис потребує --confirm: без нього лише показує план (код 3).';

export interface CliArgs {
  target: { kind: 'org'; ref: string } | { kind: 'all' };
  dryRun: boolean;
  confirm: boolean;
  limits: Partial<Record<LimitKind, number>>;
  options: EntitlementOption[];
}

const LIMIT_FLAGS = {
  '--max-screens': 'screens',
  '--max-branches': 'branches',
  '--max-users': 'users',
} as const;

/** Strict: unknown flags, repeated flags and bad numbers are errors. Values are never echoed. */
export function parseArgs(argv: readonly string[]): CliArgs {
  const seen = new Set<string>();
  let ref: string | undefined;
  let all = false;
  let dryRun = false;
  let confirm = false;
  let options: EntitlementOption[] = [...ENTITLEMENT_OPTIONS];
  const limits: Partial<Record<LimitKind, number>> = {};
  const takeValue = (flag: string, inline: string | undefined, i: number): [string, number] => {
    if (inline !== undefined) return [inline, i];
    const next = argv[i + 1];
    if (next === undefined) throw new Error(`${flag} needs a value`);
    return [next, i + 1];
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    if (seen.has(flag)) throw new Error(`${flag} is given twice`);
    if (flag === '--all' || flag === '--dry-run' || flag === '--confirm') {
      if (inline !== undefined) throw new Error(`${flag} takes no value`);
      seen.add(flag);
      if (flag === '--all') all = true;
      else if (flag === '--dry-run') dryRun = true;
      else confirm = true;
      continue;
    }
    if (flag === '--org' || flag === '--options' || flag in LIMIT_FLAGS) {
      seen.add(flag);
      const [value, next] = takeValue(flag, inline, i);
      i = next;
      if (flag === '--org') {
        if (!value.trim() || value.length > 80) throw new Error('Invalid value of: --org');
        ref = value.trim();
      } else if (flag === '--options') {
        options = parseOptions(value);
      } else {
        if (!/^\d{1,6}$/.test(value)) throw new Error(`Invalid value of: ${flag}`);
        limits[LIMIT_FLAGS[flag as keyof typeof LIMIT_FLAGS]] = Number(value);
      }
      continue;
    }
    throw new Error(`Unknown argument: ${arg.startsWith('-') ? flag : 'positional value'}`);
  }
  if (all && ref !== undefined) throw new Error('--org and --all exclude each other');
  if (!all && ref === undefined) throw new Error('Give --org <id|slug> or --all');
  const target = all ? ({ kind: 'all' } as const) : ({ kind: 'org', ref: ref! } as const);
  return { target, dryRun, confirm, limits, options };
}

function parseOptions(value: string): EntitlementOption[] {
  if (value === 'none') return [];
  const parts = value.split(',').map((p) => p.trim());
  const known = new Set<string>(ENTITLEMENT_OPTIONS);
  if (parts.some((p) => !known.has(p))) throw new Error('Invalid value of: --options');
  return ENTITLEMENT_OPTIONS.filter((o) => parts.includes(o));
}

/** Refusal that is the operator's to fix (exit 3): unknown clinic, limit below usage, no --confirm. */
export class MigrationRefusal extends Error {}
/** Our own failure with a message that is safe to print (the self-check). */
export class MigrationFailure extends Error {}

const TABLES = ['Floor', 'Doctor', 'Screen', 'User', 'Settings', 'Language'] as const;
type Table = (typeof TABLES)[number];
type Db = Prisma.TransactionClient;

/**
 * `Branch` is in `counts` only (the step creates one on purpose, so its count must change) and is
 * not part of the equality check: `sameFingerprint` compares the clinic's own tables and the
 * organization row, never branches.
 */
export interface Fingerprint {
  /** Row counts: floors, doctors, screens, users, settings, languages. */
  counts: Record<Table | 'Branch', number>;
  /** sha256 over every column but `branchId` of the clinic's rows, one per table (and the clinic). */
  hashes: Record<Table | 'Organization', string>;
}

export interface OrgPlan {
  organizationId: string;
  name: string;
  /** `skip`: the clinic has a medical access already (any status): nothing is touched. */
  action: 'migrate' | 'skip';
  before: Fingerprint;
  branch: { create: boolean; id: string | null; name: string };
  backfill: { floors: number; doctors: number };
  entitlement: { limits: Record<LimitKind, number>; options: EntitlementOption[] } | null;
}

export interface OrgResult extends OrgPlan {
  after: Fingerprint | null;
  entitlementId: string | null;
}

export interface MigrateOptions {
  now?: Date;
  /** Test hook: called after each step; a throw there must roll the whole run back. */
  onStep?: (step: 'branch' | 'backfill' | 'entitlement' | 'audit', organizationId: string) => void;
}

/**
 * Columns the running server rewrites on its own (screen heartbeat, sign-in counters, the
 * `updatedAt` Prisma bumps with them). They are not clinic data, so they stay out of the hash:
 * otherwise a heartbeat during the run would look like a change of the clinic.
 */
const VOLATILE: Partial<Record<Table, readonly string[]>> = {
  Screen: ['lastSeenAt', 'updatedAt'],
  User: ['failedAttempts', 'lockedUntil', 'updatedAt'],
};

export async function fingerprint(db: Db, organizationId: string): Promise<Fingerprint> {
  const counts = {
    Branch: await db.branch.count({ where: { organizationId } }),
  } as Fingerprint['counts'];
  const hashes = {} as Fingerprint['hashes'];
  const digest = (table: Table | 'Organization') => {
    const dropped = ['branchId', ...(table === 'Organization' ? [] : (VOLATILE[table] ?? []))];
    // The table and column names come from the constant lists above (never from input), so they are
    // spliced as identifiers; the clinic id and the dropped keys are bound parameters.
    const owner = table === 'Organization' ? 'id' : 'organizationId';
    // Rows are ordered by the filtered JSON too, so a volatile column cannot reorder them.
    return db.$queryRaw<{ n: bigint; d: string }[]>(
      Prisma.sql`SELECT count(*) AS n, encode(sha256(convert_to(COALESCE(string_agg(
         (to_jsonb(t) - ${dropped}::text[])::text, '|' ORDER BY (to_jsonb(t) - ${dropped}::text[])::text), ''), 'UTF8')), 'hex') AS d
       FROM ${Prisma.raw(`"${table}"`)} t WHERE t.${Prisma.raw(`"${owner}"`)} = ${organizationId}`,
    );
  };
  for (const table of ['Organization', ...TABLES] as const) {
    const [row] = await digest(table);
    hashes[table] = row!.d;
    if (table !== 'Organization') counts[table] = Number(row!.n);
  }
  return { counts, hashes };
}

const sameFingerprint = (a: Fingerprint, b: Fingerprint): boolean =>
  TABLES.every((t) => a.counts[t] === b.counts[t]) &&
  (Object.keys(a.hashes) as (keyof Fingerprint['hashes'])[]).every(
    (k) => a.hashes[k] === b.hashes[k],
  );

const firstBranch = (db: Db, organizationId: string) =>
  db.branch.findFirst({
    where: { organizationId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true },
  });

async function planOrg(db: Db, org: { id: string; name: string }, args: CliArgs): Promise<OrgPlan> {
  const organizationId = org.id;
  const before = await fingerprint(db, organizationId);
  const granted = await db.entitlement.count({ where: { organizationId, productCode: PRODUCT } });
  const first = await firstBranch(db, organizationId);
  const branch = {
    create: first === null,
    id: first?.id ?? null,
    name: org.name.slice(0, ORGANIZATION_LIMITS.name),
  };
  const backfill = {
    floors: await db.floor.count({ where: { organizationId, branchId: null } }),
    doctors: await db.doctor.count({ where: { organizationId, branchId: null } }),
  };
  if (granted > 0)
    return {
      organizationId,
      name: org.name,
      action: 'skip',
      before,
      branch,
      backfill,
      entitlement: null,
    };
  const usage: Record<LimitKind, number> = {
    screens: before.counts.Screen,
    branches: Math.max(before.counts.Branch, 1),
    users: before.counts.User,
  };
  const limits = {} as Record<LimitKind, number>;
  for (const kind of Object.keys(DEFAULT_LIMITS) as LimitKind[]) {
    const given = args.limits[kind];
    if (given !== undefined && given < usage[kind]) {
      throw new MigrationRefusal(
        `Ліміт ${kind}=${given} менший за поточне використання ${usage[kind]} (заклад ${org.id}). Збільште ліміт.`,
      );
    }
    limits[kind] = given ?? Math.max(DEFAULT_LIMITS[kind], usage[kind]);
  }
  return {
    organizationId,
    name: org.name,
    action: 'migrate',
    before,
    branch,
    backfill,
    entitlement: { limits, options: args.options },
  };
}

async function findOrganizations(db: Db, target: CliArgs['target']) {
  if (target.kind === 'all') {
    return db.organization.findMany({
      where: { deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true },
    });
  }
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const found = await db.organization.findFirst({
    where: {
      deletedAt: null,
      OR: [
        { id: target.ref },
        { slug: target.ref },
        ...(UUID.test(target.ref) ? [{ uuid: target.ref }] : []),
      ],
    },
    select: { id: true, name: true },
  });
  if (!found) throw new MigrationRefusal('Заклад не знайдено (або видалений).');
  return [found];
}

async function applyOrg(
  tx: Db,
  plan: OrgPlan,
  now: Date,
  onStep: MigrateOptions['onStep'],
): Promise<OrgResult> {
  const { organizationId } = plan;
  if (plan.action === 'skip' || !plan.entitlement) {
    return { ...plan, after: null, entitlementId: null };
  }
  let branchId = plan.branch.id;
  if (plan.branch.create) {
    branchId = (
      await tx.branch.create({
        data: { organizationId, name: plan.branch.name, address: '' },
        select: { id: true },
      })
    ).id;
  }
  onStep?.('branch', organizationId);
  // Same rule as the R2.3 backfill migration; raw SQL so `updatedAt` stays as it was.
  await tx.$executeRaw`UPDATE "Floor" SET "branchId" = ${branchId}
    WHERE "organizationId" = ${organizationId} AND "branchId" IS NULL`;
  await tx.$executeRaw`UPDATE "Doctor" d SET "branchId" = COALESCE(
      (SELECT f."branchId" FROM "Floor" f WHERE f."id" = d."floorId"), ${branchId})
    WHERE d."organizationId" = ${organizationId} AND d."branchId" IS NULL`;
  onStep?.('backfill', organizationId);
  const { id: entitlementId } = await tx.entitlement.create({
    data: {
      organizationId,
      productCode: PRODUCT,
      limits: plan.entitlement.limits,
      options: plan.entitlement.options,
      kind: 'no_subscription',
      status: 'active',
      startsAt: now,
      endsAt: null,
      note: NOTE,
      createdBy: 'system',
    },
    select: { id: true },
  });
  onStep?.('entitlement', organizationId);
  await tx.auditLog.create({
    data: {
      actorType: 'system',
      actor: ACTOR,
      organizationId,
      action: ACTION,
      entity: 'organization',
      entityId: organizationId,
      before: {
        branches: plan.before.counts.Branch,
        medicalAccess: false,
        floorsWithoutBranch: plan.backfill.floors,
        doctorsWithoutBranch: plan.backfill.doctors,
      },
      after: {
        branchId,
        branchCreated: plan.branch.create,
        backfilledFloors: plan.backfill.floors,
        backfilledDoctors: plan.backfill.doctors,
        entitlementId,
        productCode: PRODUCT,
        status: 'active',
        kind: 'no_subscription',
        limits: plan.entitlement.limits,
        options: plan.entitlement.options,
      },
      reason: REASON,
    },
  });
  onStep?.('audit', organizationId);
  const after = await fingerprint(tx, organizationId);
  if (!sameFingerprint(plan.before, after) || after.counts.Branch < 1) {
    throw new MigrationFailure(
      `Self-check failed for ${organizationId}: clinic data changed, rolled back`,
    );
  }
  const left =
    (await tx.floor.count({ where: { organizationId, branchId: null } })) +
    (await tx.doctor.count({ where: { organizationId, branchId: null } }));
  if (left > 0)
    throw new MigrationFailure(`Self-check failed for ${organizationId}: rows without a branch`);
  return { ...plan, after, entitlementId };
}

export interface MigrationReport {
  dryRun: boolean;
  results: OrgResult[];
}

/** Plans (and, unless `dryRun`, applies) the migration. Reads and writes in one transaction. */
export async function migrateExistingOrgs(
  db: PrismaClient,
  args: CliArgs,
  o: MigrateOptions = {},
): Promise<MigrationReport> {
  const now = o.now ?? new Date();
  if (args.dryRun) {
    // One read-only transaction: a consistent picture of all clinics.
    const results = await db.$transaction(
      async (tx) => {
        const out: OrgResult[] = [];
        for (const org of await findOrganizations(tx, args.target)) {
          out.push({ ...(await planOrg(tx, org, args)), after: null, entitlementId: null });
        }
        return out;
      },
      { isolationLevel: 'RepeatableRead', timeout: 120_000, maxWait: 10_000 },
    );
    return { dryRun: true, results };
  }
  const results = await withConflictRetry(() =>
    db.$transaction(
      async (tx) => {
        const out: OrgResult[] = [];
        for (const org of await findOrganizations(tx, args.target)) {
          out.push(await applyOrg(tx, await planOrg(tx, org, args), now, o.onStep));
        }
        return out;
      },
      { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 10_000 },
    ),
  );
  return { dryRun: false, results };
}

export interface Io {
  out(line: string): void;
  err(line: string): void;
}

function describe(r: OrgResult, dryRun: boolean): string[] {
  const head = `Заклад ${r.organizationId} «${r.name}»`;
  if (r.action === 'skip')
    return [`${head}: пропущено, доступ ${PRODUCT} уже є (нічого не змінено).`];
  const e = r.entitlement!;
  const verb = dryRun ? 'буде зроблено' : 'зроблено';
  return [
    `${head}: ${verb}:`,
    r.branch.create
      ? `  - перша філія «${r.branch.name}» (створюється)`
      : `  - філія вже є (${r.before.counts.Branch}), нова не створюється`,
    `  - філія для ${r.backfill.floors} поверхів і ${r.backfill.doctors} лікарів без філії`,
    `  - доступ ${PRODUCT}: active, без підписки, без дати закінчення; ліміти екранів/філій/користувачів ` +
      `${e.limits.screens}/${e.limits.branches}/${e.limits.users}; опції: ${e.options.join(', ') || 'немає'}`,
    '  - запис у журнал (system)',
    `  - дані не змінюються: лікарів ${r.before.counts.Doctor}, поверхів ${r.before.counts.Floor}, ` +
      `екранів ${r.before.counts.Screen}, користувачів ${r.before.counts.User}` +
      (r.after ? `; відбиток до/після збігається (${r.before.hashes.Doctor.slice(0, 12)})` : ''),
  ];
}

/** Prisma P2028 "transaction already closed": the commit may or may not have happened. */
const isClosedTransaction = (err: unknown): boolean =>
  typeof err === 'object' &&
  err !== null &&
  (err as { code?: unknown }).code === 'P2028' &&
  !/Unable to start|timeout|expired/i.test(String((err as { message?: unknown }).message));

/** The whole command; returns the exit code (0 ok, 2 arguments, 3 refusal, 1 other error). */
export async function runCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  db: PrismaClient,
  io: Io,
  o: MigrateOptions = {},
): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (err) {
    io.err(`${err instanceof Error ? err.message : 'Invalid arguments'}\n${USAGE}`);
    return 2;
  }
  try {
    // Writing needs --confirm in every environment; without it the run is a dry run that ends in a refusal.
    const refuse = !args.confirm && !args.dryRun;
    const report = await migrateExistingOrgs(db, refuse ? { ...args, dryRun: true } : args, o);
    for (const r of report.results) for (const line of describe(r, report.dryRun)) io.out(line);
    const todo = report.results.filter((r) => r.action === 'migrate').length;
    if (refuse) {
      io.err(
        todo === 0
          ? 'Змінювати нічого. / Nothing to change.'
          : 'Нічого не записано. Додайте --confirm, щоб виконати. / Nothing written. Add --confirm to apply.',
      );
      return todo === 0 ? 0 : 3;
    }
    io.out(
      todo === 0
        ? 'Нічого не змінено: усі вибрані заклади вже мають доступ.'
        : report.dryRun
          ? `Пробний запуск (--dry-run): нічого не записано, до перенесення ${todo}.`
          : `Готово: перенесено закладів ${todo}.`,
    );
    return 0;
  } catch (err) {
    if (err instanceof MigrationRefusal) {
      io.err(err.message);
      return 3;
    }
    // Our own message, or only the error class: a database error may carry a query or a row.
    io.err(
      `migrate-existing-org failed: ${
        err instanceof MigrationFailure ? err.message : err instanceof Error ? err.name : 'unknown'
      }. ${
        isClosedTransaction(err)
          ? 'Стан невизначений: перевірте командою --dry-run. / State unknown: check with --dry-run.'
          : 'Нічого не записано / Nothing was written.'
      }`,
    );
    if (isTransactionConflict(err)) io.err('Спробуйте ще раз / Try again.');
    return 1;
  }
}
