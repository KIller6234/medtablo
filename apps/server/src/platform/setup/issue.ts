// `create-superadmin`: the first platform owner appears only through a command on the server
// (ADR 0023). It creates the user in the "awaiting setup" state and one 30-minute link; the person
// sets the password and the authenticator there. Only the SHA-256 of the token is stored.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PrismaClient } from '../../db.js';
import { withConflictRetry } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import {
  hashSetupToken,
  newSetupToken,
  SETUP_ACTOR,
  SETUP_PENDING_MARKER,
  SETUP_TOKEN_TTL_MS,
} from './pending.js';

export class SuperadminRefusal extends Error {
  constructor(
    readonly code: 'owner_exists' | 'pending_exists' | 'email_taken',
    message: string,
  ) {
    super(message);
  }
}

const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

export interface CliArgs {
  email: string;
  force: boolean;
}

export const USAGE =
  'Usage: create-superadmin --email <email> [--force]\n' +
  'Створює першого суперадміна й видає одноразове посилання (30 хв) для пароля й TOTP.';

/** Strict: only --email (value or =value) and --force; anything else is a usage error. */
export function parseArgs(argv: readonly string[]): CliArgs {
  let email: string | undefined;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--force') force = true;
    else if (arg === '--email') {
      email = argv[(i += 1)];
      if (email === undefined) throw new Error('--email needs a value');
    } else if (arg.startsWith('--email=')) email = arg.slice('--email='.length);
    else throw new Error(`Unknown argument: ${arg.startsWith('-') ? arg : 'positional values'}`);
  }
  if (email === undefined) throw new Error('--email is required');
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) throw new Error('The email is not valid');
  return { email: parsed.data, force };
}

export interface IssuedSetup {
  email: string;
  token: string;
  expiresAt: Date;
  /** The user row already existed (an unfinished setup) and got a new link. */
  reissued: boolean;
}

export async function issueSuperadminSetup(
  db: PrismaClient,
  args: CliArgs,
  clock: () => number = Date.now,
): Promise<IssuedSetup> {
  const token = newSetupToken();
  // SERIALIZABLE serialises two parallel runs (the owner check and the insert are one unit); the
  // loser is retried and then sees the first one's user.
  return withConflictRetry(() =>
    db.$transaction(
      async (tx) => {
        const owner = await tx.platformUser.findFirst({
          where: { role: 'owner', disabledAt: null },
          select: { id: true },
        });
        const pendingOwner = await tx.platformUser.findFirst({
          where: { role: 'owner', disabledAt: { not: null }, passwordHash: SETUP_PENDING_MARKER },
          select: { id: true },
        });
        const same = await tx.platformUser.findUnique({
          where: { email: args.email },
          select: { id: true, role: true, disabledAt: true, passwordHash: true },
        });
        // A pending manager of the team screen is not re-issued as a superadmin.
        const samePending =
          same?.role === 'owner' &&
          same.disabledAt !== null &&
          same.passwordHash === SETUP_PENDING_MARKER;
        if (owner && !args.force) {
          throw new SuperadminRefusal(
            'owner_exists',
            'Суперадмін уже існує. Додатковий створюється лише з --force.\n' +
              'A superadmin already exists. Use --force to create an additional one.',
          );
        }
        if (same?.role !== 'owner' && same?.passwordHash === SETUP_PENDING_MARKER) {
          throw new SuperadminRefusal(
            'email_taken',
            'Цей співробітник ще не налаштував вхід і не є власником. Видайте нове посилання в ' +
              'суперадмінці, розділ «Команда».\n' +
              'This person has not finished the setup: issue a new link on the "Team" screen.',
          );
        }
        if (same && !samePending) {
          throw new SuperadminRefusal(
            'email_taken',
            'Користувач платформи з таким email уже існує (завершений або вимкнений). ' +
              'Для скидання пароля використайте platform:reset-user.\n' +
              'A platform user with this email already exists; use platform:reset-user to reset it.',
          );
        }
        if ((pendingOwner || samePending) && !args.force) {
          throw new SuperadminRefusal(
            'pending_exists',
            'Є суперадмін, який ще не завершив налаштування. Щоб видати нове посилання, додайте --force.\n' +
              'A superadmin has not finished the setup yet. Use --force to issue a new link.',
          );
        }

        const now = clock();
        const createdAt = new Date(now);
        const expiresAt = new Date(now + SETUP_TOKEN_TTL_MS);
        const id = same?.id ?? randomUUID();
        if (!same) {
          await tx.platformUser.create({
            data: {
              id,
              email: args.email,
              name: '',
              role: 'owner',
              canImpersonate: true,
              passwordHash: SETUP_PENDING_MARKER,
              totpSecretEnc: SETUP_PENDING_MARKER,
              disabledAt: createdAt,
            },
          });
        } else {
          // A new link starts the attempts again; the older links stop working at once.
          await tx.platformUser.update({
            where: { id },
            data: { failedAttempts: 0, lockedUntil: null },
          });
          await tx.platformSetupToken.updateMany({
            where: { platformUserId: id, usedAt: null },
            data: { usedAt: createdAt },
          });
        }
        await tx.platformSetupToken.create({
          data: { platformUserId: id, tokenHash: hashSetupToken(token), expiresAt, createdAt },
        });
        await writePlatformAudit(tx, {
          actor: SETUP_ACTOR,
          ip: null,
          action: 'platform_user.setup_issued',
          entity: 'platform_user',
          entityId: id,
          // Never the token, its hash or the link.
          after: {
            email: args.email,
            role: 'owner',
            expiresAt: expiresAt.toISOString(),
            reissued: Boolean(same),
            forced: args.force,
          },
          reason: 'Setup link issued on the server with create-superadmin',
        });
        return { email: args.email, token, expiresAt, reissued: Boolean(same) };
      },
      { isolationLevel: 'Serializable' },
    ),
  );
}
