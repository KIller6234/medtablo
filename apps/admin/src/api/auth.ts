import { meResponseSchema, type LoginRequest, type PublicUser } from '@medtablo/shared';
import { request } from './client.js';

export async function login(credentials: LoginRequest): Promise<PublicUser> {
  const res = await request('POST', '/api/auth/login', {
    body: credentials,
    schema: meResponseSchema,
  });
  return res.user;
}

export async function logout(): Promise<void> {
  await request('POST', '/api/auth/logout');
}

export async function me(signal?: AbortSignal): Promise<PublicUser> {
  const res = await request('GET', '/api/auth/me', {
    schema: meResponseSchema,
    quiet401: true,
    ...(signal ? { signal } : {}),
  });
  return res.user;
}
