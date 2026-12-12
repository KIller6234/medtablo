// `create-organization` (R1.5): an EMPTY clinic (no floors, doctors or screens) and the owner's
// invitation, made by the server owner on the server. No HTTP route, no demo data. The raw token
// is returned to the caller once and is never written anywhere (the journal gets none of it).
import { emailSchema, ORGANIZATION_LIMITS, orgText } from '@medtablo/shared';
import { z } from 'zod';
import type { PrismaClient } from './db.js';
import { AppError } from './http-errors.js';
import { maskEmail } from './mail/index.js';
import { slugSchema } from './platform/clients/slug.js';
import { initOrganization } from './platform/clients/service.js';
import { writePlatformAudit } from './platform/audit.js';
import { SETUP_ACTOR } from './platform/setup/pending.js';
import { isUniqueViolation, withConflictRetry } from './tx-errors.js';
import { issueInvitationIn } from './users/invitations.js';

export class OrganizationRefusal extends Error {
  constructor(
    readonly code: 'slug_taken' | 'name_taken' | 'conflict' | 'email_taken' | 'invitation_refused',
    message: string,
  ) {
    super(message);
  }
}

export const USAGE =
  'Usage: create-organization --name <name> --admin-email <email> [--slug <slug>]\n' +
  'Створює порожній заклад (без поверхів, лікарів і екранів) і видає одноразове посилання-запрошення власнику.';

const argsSchema = z.object({
  name: orgText(ORGANIZATION_LIMITS.name, 1),
  adminEmail: emailSchema,
  slug: slugSchema.nullable(),
});
export type CliArgs = z.output<typeof argsSchema>;

const FLAGS = { '--name': 'name', '--admin-email': 'adminEmail', '--slug': 'slug' } as const;

/** Strict: the three flags (value or =value) only. Values of bad input are never echoed. */
export function parseArgs(argv: readonly string[]): CliArgs {
  const raw: Partial<Record<'name' | 'adminEmail' | 'slug', string>> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const key = (FLAGS as Record<string, 'name' | 'adminEmail' | 'slug'>)[flag];
    if (!key)
      throw new Error(`Unknown argument: ${arg.startsWith('-') ? flag : 'positional value'}`);
    const value = eq === -1 ? argv[(i += 1)] : arg.slice(eq + 1);
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (raw[key] !== undefined) throw new Error(`${flag} is given twice`);
    raw[key] = value;
  }
  for (const [flag, key] of Object.entries(FLAGS)) {
    if (key !== 'slug' && raw[key] === undefined) throw new Error(`${flag} is required`);
  }
  const parsed = argsSchema.safeParse({ ...raw, slug: raw.slug ?? null });
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))];
    throw new Error(`Invalid value of: ${fields.join(', ')}`);
  }
  return parsed.data;
}

export interface CreatedOrganization {
  organizationId: string;
  token: string;
  expiresAt: Date;
}

const REASON = 'Clinic created on the server with create-organization';

export async function createOrganization(
  db: PrismaClient,
  args: CliArgs,
  now: Date = new Date(),
): Promise<CreatedOrganization> {
  try {
    return await withConflictRetry(() =>
      db.$transaction(
        async (tx) => {
          if (args.slug && (await tx.organization.count({ where: { slug: args.slug } })) > 0) {
            throw new OrganizationRefusal(
              'slug_taken',
              'Ця адреса (slug) уже зайнята.\nThis slug is taken.',
            );
          }
          const sameName = await tx.organization.count({
            where: { deletedAt: null, name: { equals: args.name, mode: 'insensitive' } },
          });
          if (sameName > 0) {
            throw new OrganizationRefusal(
              'name_taken',
              'Заклад з такою назвою вже існує.\nAn organization with this name already exists.',
            );
          }
          const known =
            (await tx.user.count({ where: { email: args.adminEmail } })) +
            (await tx.invitation.count({
              where: {
                email: args.adminEmail,
                usedAt: null,
                revokedAt: null,
                expiresAt: { gt: now },
              },
            }));
          if (known > 0) {
            throw new OrganizationRefusal(
              'email_taken',
              'Цю пошту вже використано (користувач або чинне запрошення).\nThis e-mail is already in use.',
            );
          }
          const { id } = await tx.organization.create({
            data: { name: args.name, slug: args.slug },
            select: { id: true },
          });
          await initOrganization(tx, id, 0);
          const issued = await issueInvitationIn(tx, {
            organizationId: id,
            email: args.adminEmail,
            role: 'owner',
            inviter: { platformUserId: SETUP_ACTOR.email },
            now,
          });
          const audit = {
            actor: SETUP_ACTOR,
            ip: null,
            entity: 'organization',
            organizationId: id,
            reason: REASON,
          };
          await writePlatformAudit(tx, {
            ...audit,
            action: 'client.create',
            entityId: id,
            after: { name: args.name, slug: args.slug },
          });
          await writePlatformAudit(tx, {
            ...audit,
            action: 'invitation.create',
            entity: 'invitation',
            entityId: issued.row.id,
            // The address is masked and the token is not here: the journal is read by many.
            after: {
              role: 'owner',
              email: maskEmail(args.adminEmail),
              expiresAt: issued.row.expiresAt,
            },
          });
          return { organizationId: id, token: issued.token, expiresAt: issued.row.expiresAt };
        },
        { isolationLevel: 'Serializable' },
      ),
    );
  } catch (err) {
    if (err instanceof AppError) {
      throw new OrganizationRefusal('invitation_refused', err.message);
    }
    if (isUniqueViolation(err)) {
      throw new OrganizationRefusal(
        'conflict',
        'Дані вже зайняті або змінилися одночасно, спробуйте ще раз.\nThe data is taken or changed meanwhile; try again.',
      );
    }
    throw err;
  }
}
