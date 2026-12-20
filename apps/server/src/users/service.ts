// Account management (SPEC 6.6.3). Every function takes a tenant-scoped client, so a user of
// another organization simply does not exist (404). Passwords and hashes never leave this module.
import {
  MAX_USERS_PER_ORG,
  type AssignableRole,
  type UserView,
  type userCreateSchema,
} from '@medtablo/shared';
import type { z } from 'zod';
import { hashPassword } from '../auth/passwords.js';
import type { Role } from '../auth/service.js';
import { AppError } from '../http-errors.js';
import { assertCanCreate, type Entitlements } from '../platform/entitlements/index.js';
import type { forOrganization } from '../tenant.js';
import { isUniqueViolation, withConflictRetry } from '../tx-errors.js';
import { revokeInvitationsOf, rolesAbove } from './invitations.js';

export type ScopedDb = ReturnType<typeof forOrganization>;

const FIELDS = {
  id: true,
  login: true,
  name: true,
  email: true,
  role: true,
  branchIds: true,
  createdAt: true,
  lockedUntil: true,
  emailVerifiedAt: true,
} as const;

interface Row {
  id: string;
  login: string;
  name: string;
  email: string | null;
  role: Role;
  branchIds: string[];
  createdAt: Date;
  lockedUntil: Date | null;
  emailVerifiedAt: Date | null;
}

const toView = (u: Row): UserView => ({
  id: u.id,
  login: u.login,
  name: u.name,
  email: u.email,
  role: u.role,
  // Owner and admin are never limited: what is stored for them does not count.
  branchIds: u.role === 'editor' || u.role === 'viewer' ? u.branchIds : [],
  createdAt: u.createdAt.toISOString(),
  locked: u.lockedUntil !== null && u.lockedUntil.getTime() > Date.now(),
  emailVerified: u.emailVerifiedAt !== null,
});

const notFound = () => new AppError(404, 'not_found', 'Користувача не знайдено');
const lastAdmin = () =>
  new AppError(409, 'last_admin', 'У закладі має лишитися хоча б один адміністратор');
const loginTaken = () => new AppError(409, 'login_taken', 'Такий логін уже зайнятий');
const ownerProtected = () =>
  new AppError(
    409,
    'owner_protected',
    'Власника закладу не можна змінити чи видалити: власник може лише передати власність',
  );
const notOwner = () => new AppError(403, 'forbidden', 'Недостатньо прав');

/** Journal actors that are not accounts: no user may be mistaken for them. */
export const RESERVED_LOGINS: ReadonlySet<string> = new Set(['system', 'server-cli']);

const looksLikeAddress = (v: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

/**
 * A login that is an address is allowed only when it is the account's own address: "forgot password"
 * accepts a login or an address, and a login equal to somebody else's address would capture the mail
 * meant for them.
 */
export const loginIsForeignAddress = (login: string, own: string | null | undefined): boolean =>
  looksLikeAddress(login) && login !== own;

export async function listUsers(db: ScopedDb): Promise<UserView[]> {
  const rows = await db.user.findMany({ select: FIELDS, orderBy: { login: 'asc' } });
  return rows.map(toView);
}

/**
 * КК-6: only an editor or viewer may be limited, and only to branches of this clinic (the tenant
 * client does not see any other).
 */
export async function assertBranchGrant(
  db: Pick<ScopedDb, 'branch'>,
  role: Role,
  branchIds: string[],
): Promise<void> {
  if (branchIds.length === 0) return;
  if (role !== 'editor' && role !== 'viewer') {
    throw new AppError(
      409,
      'branches_not_allowed',
      'Власник і адміністратор завжди мають доступ до всіх філій',
    );
  }
  if ((await db.branch.count({ where: { id: { in: branchIds } } })) !== branchIds.length) {
    throw new AppError(400, 'branch_not_found', 'Філію не знайдено');
  }
}

/** Replaces the branch list of an account; it applies to the next request (no new sign-in). */
export function setBranches(db: ScopedDb, id: string, branchIds: string[]) {
  return guarded(db, async (tx) => {
    const row = await tx.user.findFirst({ where: { id }, select: FIELDS });
    if (!row) throw notFound();
    await assertBranchGrant(tx, row.role, branchIds);
    const from = row.branchIds;
    const changed =
      from.length !== branchIds.length || branchIds.some((branch) => !from.includes(branch));
    if (changed) await tx.user.updateMany({ where: { id }, data: { branchIds } });
    return { user: toView({ ...row, branchIds }), from, changed };
  });
}

export async function createUser(
  db: ScopedDb,
  organizationId: string,
  input: z.output<typeof userCreateSchema>,
  entitlements: Entitlements,
): Promise<UserView> {
  if (RESERVED_LOGINS.has(input.login)) {
    throw new AppError(409, 'login_reserved', 'Цей логін зарезервований системою, оберіть інший');
  }
  if (loginIsForeignAddress(input.login, input.email)) {
    throw new AppError(409, 'login_reserved', 'Логін не може бути чужою поштовою адресою');
  }
  const branchIds = input.branchIds ?? [];
  await assertBranchGrant(db, input.role, branchIds);
  const passwordHash = await hashPassword(input.password);
  await entitlements.preload(organizationId);
  try {
    // Serializable: parallel creations at a limit cannot both pass the count.
    return await guarded(db, async (tx) => {
      await assertCanCreate(entitlements, organizationId, 'users', tx);
      if ((await tx.user.count()) >= MAX_USERS_PER_ORG) {
        throw new AppError(409, 'too_many_users', 'Досягнуто максимальну кількість користувачів');
      }
      const row = await tx.user.create({
        data: {
          organizationId,
          login: input.login,
          name: input.name,
          role: input.role,
          branchIds,
          ...(input.email ? { email: input.email } : {}),
          passwordHash,
        },
        select: FIELDS,
      });
      return toView(row);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw loginTaken();
    throw err;
  }
}

/**
 * Serializable: two admins demoting or deleting each other at the same moment cannot both pass the
 * "is there another admin" check.
 */
const guarded = <T>(
  db: ScopedDb,
  run: (tx: Parameters<Parameters<ScopedDb['$transaction']>[0]>[0]) => Promise<T>,
) => withConflictRetry(() => db.$transaction(run, { isolationLevel: 'Serializable' }));

/** The owner is an administrator too: an organization with an owner never runs out of them. */
const ADMINS = { role: { in: ['owner', 'admin'] as Role[] } };

/** Changes the role and ends every session of that user. */
export function changeRole(db: ScopedDb, id: string, role: AssignableRole) {
  return guarded(db, async (tx) => {
    const row = await tx.user.findFirst({ where: { id }, select: FIELDS });
    if (!row) throw notFound();
    if (row.role === 'owner') throw ownerProtected();
    if (row.role === role) return { user: toView(row), from: row.role, changed: false };
    if (row.role === 'admin' && (await tx.user.count({ where: ADMINS })) <= 1) {
      throw lastAdmin();
    }
    // An administrator has no branch limit: the old list must not come back on a later demotion.
    const cleared = role === 'admin' ? { branchIds: [] } : {};
    await tx.user.updateMany({ where: { id }, data: { role, ...cleared } });
    // Invitations that the new role could not have sent stop working (ADR 0022).
    await revokeInvitationsOf(tx, id, new Date(), rolesAbove(role));
    // Support sessions are closed (and journalled) by the platform side, not swept here.
    await tx.session.deleteMany({ where: { userId: id, impersonatedBy: null } });
    return { user: toView({ ...row, ...cleared, role }), from: row.role, changed: true };
  });
}

export function deleteUser(db: ScopedDb, id: string) {
  return guarded(db, async (tx) => {
    const row = await tx.user.findFirst({ where: { id }, select: FIELDS });
    if (!row) throw notFound();
    if (row.role === 'owner') throw ownerProtected();
    if (row.role === 'admin' && (await tx.user.count({ where: ADMINS })) <= 1) {
      throw lastAdmin();
    }
    await revokeInvitationsOf(tx, id, new Date());
    await tx.user.deleteMany({ where: { id } }); // sessions cascade
    return toView(row);
  });
}

/**
 * The owner hands the clinic to an administrator and becomes an administrator. The new owner signs in
 * again. The previous owner is demoted first (one owner per organization is a database rule).
 */
export function transferOwnership(db: ScopedDb, ownerId: string, id: string) {
  return guarded(db, async (tx) => {
    const row = await tx.user.findFirst({ where: { id }, select: FIELDS });
    if (!row) throw notFound();
    if (row.role !== 'admin') {
      throw new AppError(409, 'not_admin', 'Передати власність можна лише адміністратору');
    }
    const { count } = await tx.user.updateMany({
      where: { id: ownerId, role: 'owner' },
      data: { role: 'admin' },
    });
    if (count === 0) throw notOwner();
    await tx.user.updateMany({ where: { id }, data: { role: 'owner' } });
    // Support sessions are closed (and journalled) by the platform side, not swept here.
    await tx.session.deleteMany({ where: { userId: id, impersonatedBy: null } });
    return toView({ ...row, role: 'owner' });
  });
}

/**
 * Sets a password chosen by somebody else (admin, server owner): unlocks the account and ends all
 * its sessions. The user row is written BEFORE the sessions are deleted: a sign-in with the old
 * password that runs in parallel either fails or has its session deleted here.
 *
 * The owner is refused (an administrator would take the clinic over by choosing the password), and
 * the write itself carries that condition: the account may become the owner while the password is
 * hashed. Only the server CLI passes `allowOwner`: it is the way back in.
 */
export async function setPassword(
  db: ScopedDb,
  id: string,
  password: string,
  { allowOwner = false }: { allowOwner?: boolean } = {},
): Promise<UserView> {
  const target = await db.user.findFirst({ where: { id }, select: { login: true, role: true } });
  if (!target) throw notFound();
  if (!allowOwner && target.role === 'owner') throw ownerProtected();
  if (password.toLowerCase() === target.login) {
    throw new AppError(400, 'password_is_login', 'Пароль не може збігатися з логіном');
  }
  const passwordHash = await hashPassword(password);
  return db.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id, ...(allowOwner ? {} : { role: { not: 'owner' as const } }) },
      data: { passwordHash, failedAttempts: 0, lockedUntil: null },
    });
    if (count === 0) {
      throw (await tx.user.count({ where: { id } })) ? ownerProtected() : notFound();
    }
    // Support sessions are closed (and journalled) by the platform side, not swept here.
    await tx.session.deleteMany({ where: { userId: id, impersonatedBy: null } });
    return toView(await tx.user.findFirstOrThrow({ where: { id }, select: FIELDS }));
  });
}

/**
 * Sets or clears the address "forgot password" writes to. Who may: the person themself (with the
 * current password), or the owner for somebody else; an administrator cannot redirect a colleague's
 * reset. A changed address also drops the unused reset links of the account and ends its sessions,
 * so a link mailed to the old address is dead. A changed address is unconfirmed until its link is used (ADR 0028).
 */
export async function setEmail(
  db: ScopedDb,
  id: string,
  email: string | null,
  actor: { id: string; role: Role },
  /** Checks the own current password under the sign-in attempt counter (auth service). */
  confirmPassword: () => Promise<void>,
): Promise<{ user: UserView; changed: boolean }> {
  const self = actor.id === id;
  if (!self && actor.role !== 'owner') throw notOwner();
  if (self) await confirmPassword();
  return db.$transaction(async (tx) => {
    const before = await tx.user.findFirst({ where: { id }, select: { email: true } });
    if (!before) throw notFound();
    const changed = before.email !== email;
    const { count } = await tx.user.updateMany({
      where: { id, ...(self ? {} : { role: { not: 'owner' as const } }) },
      // A new address is not confirmed yet, and the link mailed to the old one is dead (ADR 0028).
      // The date of the last mail stays: changing the address back and forth is no way around the limit.
      data: {
        email,
        ...(changed
          ? {
              emailVerifiedAt: null,
              emailVerifyTokenHash: null,
              emailVerifyExpiresAt: null,
            }
          : {}),
      },
    });
    if (count === 0) throw ownerProtected();
    if (changed) {
      await tx.passwordResetToken.deleteMany({ where: { userId: id, usedAt: null } });
      if (!self) await tx.session.deleteMany({ where: { userId: id, impersonatedBy: null } });
    }
    return {
      user: toView(await tx.user.findFirstOrThrow({ where: { id }, select: FIELDS })),
      changed,
    };
  });
}
