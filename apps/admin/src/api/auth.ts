import { meResponseSchema, type LoginRequest, type PublicUser } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

/** Present only in a support session (a platform user acting as the clinic owner). */
const impersonationSchema = z.object({
  organizationName: z.string(),
  by: z.string(),
  expiresAt: z.string(),
});
export type Impersonation = z.infer<typeof impersonationSchema>;

const meSchema = meResponseSchema.extend({ impersonation: impersonationSchema.nullish() });

/** `clinic`: the address of the branded page; only users of that organization sign in there. */
export async function login(credentials: LoginRequest & { clinic?: string }): Promise<PublicUser> {
  const res = await request('POST', '/api/auth/login', {
    body: credentials,
    schema: meResponseSchema,
  });
  return res.user;
}

export async function logout(): Promise<void> {
  await request('POST', '/api/auth/logout');
}

export async function me(
  signal?: AbortSignal,
): Promise<{ user: PublicUser; impersonation: Impersonation | null }> {
  const res = await request('GET', '/api/auth/me', {
    schema: meSchema,
    quiet401: true,
    ...(signal ? { signal } : {}),
  });
  return { user: res.user, impersonation: res.impersonation ?? null };
}

/** Trades the one-time ticket from the superadmin for a session cookie (no sign-in needed). */
export async function exchangeTicket(ticket: string): Promise<void> {
  await request('POST', '/api/auth/impersonation/exchange', {
    body: { ticket },
    quiet401: true,
  });
}

export async function endImpersonation(): Promise<void> {
  await request('POST', '/api/auth/impersonation/end');
}
