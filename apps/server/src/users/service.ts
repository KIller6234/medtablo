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
import type { forOrganization } from '../tenant.js';
import { isUniqueViolation, withConflictRetry } from '../tx-errors.js';

export type ScopedDb = ReturnType<typeof forOrganization>;

const FIELDS = {
  id: true,
  login: true,
  name: true,
  role: true,
  createdAt: true,
  lockedUntil: true,
} as const;

interface Row {
  id: string;
  login: string;
  name: string;
  role: Role;
  createdAt: Date;
  lockedUntil: Date | null;
}

const toView = (u: Row): UserView => ({
  id: u.id,
  login: u.login,
  name: u.name,
  role: u.role,
  createdAt: u.createdAt.toISOString(),
  locked: u.lockedUntil !== null && u.lockedUntil.getTime() > Date.now(),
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
const RESERVED_LOGINS: ReadonlySet<string> = new Set(['system', 'server-cli']);

export async function listUsers(db: ScopedDb): Promise<UserView[]> {
  const rows = await db.user.findMany({ select: FIELDS, orderBy: { login: 'asc' } });
  return rows.map(toView);
}

export async function createUser(
  db: ScopedDb,
  organizationId: string,
  input: z.output<typeof userCreateSchema>,
): Promise<UserView> {
  if (RESERVED_LOGINS.has(input.login)) {
    throw new AppError(409, 'login_reserved', 'Цей логін зарезервований системою, оберіть інший');
  }
  if ((await db.user.count()) >= MAX_USERS_PER_ORG) {
    throw new AppError(409, 'too_many_users', 'Досягнуто максимальну кількість користувачів');
  }
  const passwordHash = await hashPassword(input.password);
  try {
    const row = await db.user.create({
      data: {
        organizationId,
        login: input.login,
        name: input.name,
        role: input.role,
        passwordHash,
      },
      select: FIELDS,
    });
    return toView(row);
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
    await tx.user.updateMany({ where: { id }, data: { role } });
    await tx.session.deleteMany({ where: { userId: id } });
    return { user: toView({ ...row, role }), from: row.role, changed: true };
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
    await tx.session.deleteMany({ where: { userId: id } });
    return toView({ ...row, role: 'owner' });
  });
}

/** Refuses an administrator who would take the clinic over by choosing the owner's password. */
export async function assertNotOwner(db: ScopedDb, id: string): Promise<void> {
  const row = await db.user.findFirst({ where: { id }, select: { role: true } });
  if (row?.role === 'owner') throw ownerProtected();
}

/**
 * Sets a password chosen by somebody else (admin, server owner): unlocks the account and ends all
 * its sessions. The user row is written BEFORE the sessions are deleted: a sign-in with the old
 * password that runs in parallel either fails or has its session deleted here.
 */
export async function setPassword(db: ScopedDb, id: string, password: string): Promise<UserView> {
  const target = await db.user.findFirst({ where: { id }, select: { login: true } });
  if (!target) throw notFound();
  if (password.toLowerCase() === target.login) {
    throw new AppError(400, 'password_is_login', 'Пароль не може збігатися з логіном');
  }
  const passwordHash = await hashPassword(password);
  return db.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id },
      data: { passwordHash, failedAttempts: 0, lockedUntil: null },
    });
    if (count === 0) throw notFound();
    await tx.session.deleteMany({ where: { userId: id } });
    return toView(await tx.user.findFirstOrThrow({ where: { id }, select: FIELDS }));
  });
}
