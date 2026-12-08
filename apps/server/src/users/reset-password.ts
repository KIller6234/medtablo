// The server owner's way back in (CLI, see ../reset-password-cli.ts): no session, no organization
// until the login is found.
import { newPasswordSchema, PASSWORD_MAX, PASSWORD_MIN } from '@medtablo/shared';
import { createAuditWriter } from '../audit/index.js';
import { endSupportSessionsWhere } from '../auth/impersonation.js';
import { unscopedAuthRepo } from '../auth/unscoped.js';
import type { PrismaClient } from '../db.js';
import { forOrganization, NOOP_HOOKS } from '../tenant.js';
import { setPassword } from './service.js';

export async function resetPasswordByLogin(
  db: PrismaClient,
  login: string,
  password: string,
): Promise<void> {
  if (!newPasswordSchema.safeParse(password).success) {
    throw new Error(`The password must be ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`);
  }
  const user = await unscopedAuthRepo(db).findUserByLogin(login.trim().toLowerCase());
  if (!user || user.organization.deletedAt) throw new Error('User not found');
  if (password.toLowerCase() === user.login) {
    throw new Error('The password must differ from the login');
  }
  const scoped = forOrganization(db, user.organizationId, NOOP_HOOKS);
  await setPassword(scoped, user.id, password, { allowOwner: true });
  await db.$transaction((tx) =>
    endSupportSessionsWhere(tx, { organizationId: user.organizationId, userId: user.id }, null),
  );
  const log = { error: () => console.error('warning: the journal row was not written') };
  await createAuditWriter(db, log as never).write({
    organizationId: user.organizationId,
    actorType: 'system',
    actor: 'server-cli',
    action: 'password_reset',
    entity: 'user',
    entityId: user.id,
    details: { login: user.login },
  });
}
