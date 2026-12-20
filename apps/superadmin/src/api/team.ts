// СА-11: the platform team. Every change carries a reason; the server asks for a step-up.
import { z } from 'zod';
import { request } from './client.js';

const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  role: z.string(),
  state: z.enum(['active', 'disabled', 'pending', 'link_expired']),
  canImpersonate: z.boolean(),
  lastLoginAt: z.string().nullable(),
  linkExpiresAt: z.string().nullable(),
});
const listSchema = z.object({ selfId: z.string(), items: z.array(userSchema) });
const issuedSchema = z.object({
  user: userSchema,
  /** Absent when the letter went out: only the person has it. */
  link: z.string().optional(),
  expiresAt: z.string(),
  delivery: z.enum(['sent', 'failed', 'not_configured']),
});
const changedSchema = z.object({ user: userSchema });
const roleSchema = z.union([issuedSchema, changedSchema]);

export type TeamUser = z.infer<typeof userSchema>;
export type TeamList = z.infer<typeof listSchema>;
export type IssuedLink = z.infer<typeof issuedSchema>;
export type TeamRole = 'owner' | 'manager';

const PATH = '/api/platform/team';
const one = (id: string) => `${PATH}/${encodeURIComponent(id)}`;

export const listTeam = (signal?: AbortSignal): Promise<TeamList> =>
  request('GET', PATH, { schema: listSchema, ...(signal ? { signal } : {}) });

export const addMember = (body: {
  email: string;
  name: string;
  role: TeamRole;
  reason: string;
}): Promise<IssuedLink> => request('POST', PATH, { body, schema: issuedSchema });

/** A link comes back when a live one of a waiting person had to be replaced. */
export async function changeRole(
  id: string,
  role: TeamRole,
  reason: string,
): Promise<IssuedLink | null> {
  const res = await request('PATCH', `${one(id)}/role`, {
    body: { role, reason },
    schema: roleSchema,
  });
  return 'delivery' in res ? res : null;
}

export async function setEnabled(id: string, enabled: boolean, reason: string): Promise<void> {
  await request('POST', `${one(id)}/${enabled ? 'enable' : 'disable'}`, {
    body: { reason },
    schema: changedSchema,
  });
}

export const resetMember = (id: string, reason: string): Promise<IssuedLink> =>
  request('POST', `${one(id)}/reset`, { body: { reason }, schema: issuedSchema });

export async function setCabinetRight(
  id: string,
  canImpersonate: boolean,
  reason: string,
): Promise<void> {
  await request('PATCH', `/api/platform/users/${encodeURIComponent(id)}/impersonation`, {
    body: { canImpersonate, reason },
  });
}
