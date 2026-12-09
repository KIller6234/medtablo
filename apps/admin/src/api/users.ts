import {
  userListSchema,
  userViewSchema,
  type AssignableRole,
  type OwnPasswordChange,
  type UserCreate,
  type UserView,
} from '@medtablo/shared';
import { request } from './client.js';

const one = (id: string) => `/api/users/${encodeURIComponent(id)}`;

export async function listUsers(signal?: AbortSignal): Promise<UserView[]> {
  const res = await request('GET', '/api/users', {
    schema: userListSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export const createUser = (body: UserCreate): Promise<UserView> =>
  request('POST', '/api/users', { body, schema: userViewSchema });

export const changeUserRole = (id: string, role: AssignableRole): Promise<UserView> =>
  request('PATCH', one(id), { body: { role }, schema: userViewSchema });

export const transferOwnership = (id: string): Promise<UserView> =>
  request('POST', `${one(id)}/transfer-ownership`, { schema: userViewSchema });

export const setUserPassword = (id: string, password: string): Promise<undefined> =>
  request('PUT', `${one(id)}/password`, { body: { password } });

export const setUserEmail = (
  id: string,
  email: string | null,
  currentPassword?: string,
): Promise<UserView> =>
  request('PUT', `${one(id)}/email`, {
    body: currentPassword ? { email, currentPassword } : { email },
    schema: userViewSchema,
  });

export const deleteUser = (id: string): Promise<undefined> => request('DELETE', one(id));

export const changeOwnPassword = (body: OwnPasswordChange): Promise<undefined> =>
  request('POST', '/api/account/password', { body });
