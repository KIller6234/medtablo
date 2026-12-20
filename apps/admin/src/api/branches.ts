import {
  branchListSchema,
  type BranchOption,
  type UserView,
  userViewSchema,
} from '@medtablo/shared';
import { request } from './client.js';

/** Every branch of the clinic (administrators only), whatever the header switcher shows. */
export async function listBranches(signal?: AbortSignal): Promise<BranchOption[]> {
  const res = await request('GET', '/api/branches', {
    schema: branchListSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export const setUserBranches = (id: string, branchIds: string[]): Promise<UserView> =>
  request('PUT', `/api/users/${encodeURIComponent(id)}/branches`, {
    body: { branchIds },
    schema: userViewSchema,
  });
