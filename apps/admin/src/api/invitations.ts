import {
  invitationIssuedSchema,
  invitationListSchema,
  type AssignableRole,
  type InvitationIssued,
  type InvitationView,
} from '@medtablo/shared';
import { request } from './client.js';

export async function listInvitations(signal?: AbortSignal): Promise<InvitationView[]> {
  const res = await request('GET', '/api/invitations', {
    schema: invitationListSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export const createInvitation = (body: {
  email: string;
  role: AssignableRole;
  branchIds?: string[];
}): Promise<InvitationIssued> =>
  request('POST', '/api/invitations', { body, schema: invitationIssuedSchema });

export const revokeInvitation = (id: string): Promise<undefined> =>
  request('DELETE', `/api/invitations/${encodeURIComponent(id)}`);
