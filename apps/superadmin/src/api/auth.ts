import { z } from 'zod';
import { LOGIN_PATH, request } from './client.js';
import { noteStepUp } from './stepUp.js';

const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.enum(['owner', 'manager', 'partner']),
  /** The right to sign in to a clinic cabinet; the platform owner always has it. */
  canImpersonate: z.boolean().optional(),
});
const meSchema = z.object({
  user: userSchema,
  /** When the step-up mark of this session ends (ADR 0038); absent or null = none. */
  stepUpUntil: z.string().nullable().optional(),
});

export type PlatformUser = z.infer<typeof userSchema>;
export type PlatformRole = PlatformUser['role'];
export interface Credentials {
  email: string;
  password: string;
  code: string;
}

export async function login(credentials: Credentials): Promise<PlatformUser> {
  return (await request('POST', LOGIN_PATH, { body: credentials, schema: meSchema })).user;
}

export async function logout(): Promise<void> {
  await request('POST', '/api/platform/auth/logout');
}

/** Ends every session of this user, this one included. */
export async function logoutAll(): Promise<void> {
  await request('POST', '/api/platform/auth/logout-all');
}

export async function me(signal?: AbortSignal): Promise<PlatformUser> {
  const res = await request('GET', '/api/platform/auth/me', {
    schema: meSchema,
    quiet401: true,
    ...(signal ? { signal } : {}),
  });
  noteStepUp(res.stepUpUntil ?? null);
  return res.user;
}

/** What the server decides again on every call: this only decides whether to show the button. */
export const mayImpersonate = (user: PlatformUser): boolean =>
  user.role === 'owner' || user.canImpersonate === true;
