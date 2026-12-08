// The platform roles that may do anything today (ADR 0017). Every other role of the data model is
// denied: at sign-in and by platformGuard().
import type { PlatformRole } from '../generated/prisma/client.js';

export type PlatformMvpRole = Extract<PlatformRole, 'owner' | 'manager'>;

export const PLATFORM_MVP_ROLES: readonly PlatformMvpRole[] = ['owner', 'manager'];

export const isMvpRole = (role: string): role is PlatformMvpRole =>
  (PLATFORM_MVP_ROLES as readonly string[]).includes(role);

export interface PlatformActor {
  id: string;
  email: string;
}

export interface PlatformUserView extends PlatformActor {
  name: string;
  role: PlatformMvpRole;
}

/** The platform owner always may sign in as a client (ADR 0019); others only with the flag. */
export const mayImpersonate = (u: { role: string; canImpersonate: boolean }): boolean =>
  u.role === 'owner' || u.canImpersonate;
