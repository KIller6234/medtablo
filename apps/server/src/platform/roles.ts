// The platform roles that may do anything today (ADR 0017). Every other role of the data model is
// denied: at sign-in and by platformGuard().
import type { PlatformRole } from '../generated/prisma/client.js';

export type PlatformMvpRole = Extract<PlatformRole, 'owner' | 'manager'>;

export const PLATFORM_MVP_ROLES: readonly PlatformMvpRole[] = ['owner', 'manager'];

export const isMvpRole = (role: string): role is PlatformMvpRole =>
  (PLATFORM_MVP_ROLES as readonly string[]).includes(role);

/**
 * Roles that may sign in: the staff roles above and the partner (ADR 0050). A partner is NOT in
 * PLATFORM_MVP_ROLES, so `platformGuard()` without arguments never lets it in.
 */
export type PlatformSignInRole = PlatformMvpRole | 'partner';

export const isSignInRole = (role: string): role is PlatformSignInRole =>
  role === 'partner' || isMvpRole(role);

export interface PlatformActor {
  id: string;
  email: string;
}

export interface PlatformUserView extends PlatformActor {
  name: string;
  role: PlatformSignInRole;
  /** The partner of a partner login (ADR 0050), null for the staff. */
  partnerId: string | null;
}

/** The platform owner always may sign in as a client (ADR 0019); others only with the flag. */
export const mayImpersonate = (u: { role: string; canImpersonate: boolean }): boolean =>
  u.role !== 'partner' && (u.role === 'owner' || u.canImpersonate);
