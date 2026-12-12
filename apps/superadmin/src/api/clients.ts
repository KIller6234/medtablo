// The client and access API of the superadmin (server: apps/server/src/platform/clients).
import { z } from 'zod';
import { request } from './client.js';

const statusSchema = z.enum(['trial', 'active', 'past_due', 'suspended', 'closed']);
const kindSchema = z.enum(['subscription', 'no_subscription']);
export const OPTIONS = ['queue', 'widget', 'api', 'branding'] as const;
const optionSchema = z.enum(OPTIONS);
const limitsSchema = z.object({
  screens: z.number(),
  branches: z.number(),
  users: z.number(),
  operators: z.number().optional(),
});

export type Status = z.infer<typeof statusSchema>;
export type Kind = z.infer<typeof kindSchema>;
export type Option = z.infer<typeof optionSchema>;
export const STATUSES = statusSchema.options;

const listSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      edrpou: z.string().nullable(),
      region: z.number(),
      screens: z.number(),
      accesses: z.array(
        z.object({
          productCode: z.string(),
          status: statusSchema,
          kind: kindSchema,
          endsOn: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type ClientList = z.infer<typeof listSchema>;

const optionsSchema = z.object({
  today: z.string(),
  regions: z.array(z.string()),
  products: z.array(z.object({ code: z.string(), name: z.string(), status: z.string() })),
  plans: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      productCodes: z.array(z.string()),
      priceKind: z.enum(['per_screen', 'per_org']),
      period: z.enum(['month', 'year']),
      priceKop: z.number(),
      limits: limitsSchema,
      defaultOptions: z.array(optionSchema),
    }),
  ),
});
export type FormOptions = z.infer<typeof optionsSchema>;

const accessSchema = z.object({
  id: z.string(),
  productCode: z.string(),
  productName: z.string(),
  planName: z.string().nullable(),
  kind: kindSchema,
  status: statusSchema,
  startsOn: z.string(),
  endsOn: z.string().nullable(),
  endsAt: z.string().nullable(),
  limits: limitsSchema,
  options: z.array(optionSchema),
  branchIds: z.array(z.string()),
  priceKop: z.number(),
  discountPct: z.number(),
  note: z.string(),
});
export type Access = z.infer<typeof accessSchema>;

const cardSchema = z.object({
  client: z.object({
    id: z.string(),
    name: z.string(),
    edrpou: z.string().nullable(),
    region: z.number(),
    contacts: z.object({
      person: z.string().optional(),
      phone: z.string().optional(),
      email: z.string().optional(),
    }),
    createdAt: z.string(),
    uuid: z.string(),
    slug: z.string().nullable(),
    maxBranches: z.number().nullable(),
    maxScreens: z.number().nullable(),
    maxUsers: z.number().nullable(),
  }),
  addresses: z.object({ uuid: z.string().nullable(), slug: z.string().nullable() }),
  accesses: z.array(accessSchema),
  branches: z.array(z.object({ id: z.string(), name: z.string(), address: z.string() })),
  screens: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      branchId: z.string().nullable(),
      floor: z.number().nullable(),
      paired: z.boolean(),
      lastSeenAt: z.string().nullable(),
    }),
  ),
  users: z.array(
    z.object({
      id: z.string(),
      login: z.string(),
      name: z.string(),
      role: z.enum(['owner', 'admin', 'editor', 'viewer']),
    }),
  ),
});
export type ClientCard = z.infer<typeof cardSchema>;
export type Branch = ClientCard['branches'][number];

const historySchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      at: z.string(),
      actor: z.string(),
      action: z.string(),
      entityId: z.string().nullable(),
      reason: z.string().nullable(),
      before: z.record(z.string(), z.unknown()).nullable(),
      after: z.record(z.string(), z.unknown()).nullable(),
    }),
  ),
});
export type History = z.infer<typeof historySchema>;

const ROOT = '/api/platform/clients';
const one = (id: string) => `${ROOT}/${encodeURIComponent(id)}`;
const idSchema = z.object({ id: z.string() });

export const listClients = (query: URLSearchParams, signal: AbortSignal) =>
  request('GET', `${ROOT}?${query}`, { schema: listSchema, signal });
export const formOptions = (signal: AbortSignal) =>
  request('GET', `${ROOT}/options`, { schema: optionsSchema, signal });
export const clientCard = (id: string, signal: AbortSignal) =>
  request('GET', one(id), { schema: cardSchema, signal });
export const clientHistory = (id: string, page: number, signal: AbortSignal) =>
  request('GET', `${one(id)}/history?page=${page}`, { schema: historySchema, signal });

export interface NewClient {
  name: string;
  edrpou: string | null;
  region: number;
  contacts: { person: string; phone: string; email: string };
  reason: string;
}
export const createClient = (body: NewClient) => request('POST', ROOT, { body, schema: idSchema });

export interface Limits {
  maxBranches: number | null;
  maxScreens: number | null;
  maxUsers: number | null;
  slug: string | null;
  reason: string;
}
export const setLimits = (id: string, body: Limits) =>
  request('PATCH', `${one(id)}/limits`, { body });

export interface BranchInput {
  name: string;
  address: string;
  reason: string;
}
export const createBranch = (id: string, body: BranchInput) =>
  request('POST', `${one(id)}/branches`, { body });
export const updateBranch = (id: string, branchId: string, body: BranchInput) =>
  request('PATCH', `${one(id)}/branches/${encodeURIComponent(branchId)}`, { body });

export const appointOwner = (id: string, userId: string, reason: string) =>
  request('POST', `${one(id)}/owner`, { body: { userId, reason } });

const ownerInvitationSchema = z.object({
  delivery: z.enum(['sent', 'failed']),
  /** Only on a development machine without SMTP. */
  devLink: z.string().optional(),
});
export type OwnerInvitation = z.infer<typeof ownerInvitationSchema>;

export const inviteOwner = (id: string, email: string, reason: string): Promise<OwnerInvitation> =>
  request('POST', `${one(id)}/owner-invitation`, {
    body: { email, reason },
    schema: ownerInvitationSchema,
  });

export const revokeOwnerInvitation = (id: string, reason: string): Promise<undefined> =>
  request('DELETE', `${one(id)}/owner-invitation`, { body: { reason } });

export interface Grant {
  productCode: string;
  planId: string | null;
  kind: Kind;
  status: 'trial' | 'active';
  startsOn: string;
  endsOn: string | null;
  limits: { screens: number; branches: number; users: number };
  options: Option[];
  branchIds: string[];
  priceKop: number;
  discountPct: number;
  note: string;
  reason: string;
}
export const grantAccess = (id: string, body: Grant) =>
  request('POST', `${one(id)}/entitlements`, { body, schema: idSchema });

const access = (id: string, entitlementId: string) =>
  `${one(id)}/entitlements/${encodeURIComponent(entitlementId)}`;
export const changeStatus = (id: string, entitlementId: string, status: Status, reason: string) =>
  request('POST', `${access(id, entitlementId)}/status`, { body: { status, reason } });

export type Extension = ({ months: 1 | 3 | 6 | 12 } | { until: string }) & {
  currentEndsAt: string;
  reason: string;
};
export const extendAccess = (id: string, entitlementId: string, body: Extension) =>
  request('POST', `${access(id, entitlementId)}/extend`, {
    body,
    schema: z.object({ endsOn: z.string() }),
  });

const TICKET_PATH = '/admin/impersonate';
const TICKET_VALUE = /^[\w.~%-]+$/;

/**
 * The one-time link the server returns: the cabinet ticket page and nothing else. Relative (one
 * origin through the dev proxy) or absolute http(s) (the configured cabinet origin); no credentials,
 * no other path, no query, and a fragment of exactly one parameter `ticket` (a fragment is never
 * sent to a server, so the ticket stays out of access logs). Anything else is not followed.
 */
export function isTicketUrl(value: string): boolean {
  if (value.startsWith('//') || value.includes('\\')) return false;
  if (!value.startsWith('/') && !/^https?:\/\//.test(value)) return false;
  let u: URL;
  try {
    u = new URL(value, 'http://relative.invalid');
  } catch {
    return false;
  }
  const relative = value.startsWith('/');
  if (!relative && u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password || u.search || value.includes('?')) return false;
  if (u.pathname !== TICKET_PATH) return false;
  if (value.indexOf('#') !== value.lastIndexOf('#')) return false;
  const params = [...new URLSearchParams(u.hash.slice(1))];
  const ticket = params.find(([key]) => key === 'ticket')?.[1] ?? null;
  return params.length === 1 && ticket !== null && TICKET_VALUE.test(ticket);
}

const impersonationSchema = z.object({ url: z.string().max(512).refine(isTicketUrl) });
export const impersonate = (id: string, reason: string) =>
  request('POST', `${one(id)}/impersonate`, { body: { reason }, schema: impersonationSchema });

const scheduleSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      next: z.object({ to: statusSchema, at: z.string() }).nullable(),
      last: z
        .object({ at: z.string(), from: statusSchema.nullable(), to: statusSchema.nullable() })
        .nullable(),
    }),
  ),
});
export type AccessSchedule = z.infer<typeof scheduleSchema>['items'][number];

/** The next automatic status step and the last automatic change of every access of a client. */
export const accessSchedule = (id: string, signal: AbortSignal) =>
  request('GET', `${one(id)}/access-schedule`, { schema: scheduleSchema, signal });

const bulkResultSchema = z.discriminatedUnion('status', [
  z.object({ clientId: z.string(), status: z.literal('ok'), endsOn: z.string() }),
  z.object({ clientId: z.string(), status: z.literal('skipped'), code: z.string() }),
]);
const bulkSchema = z.object({
  total: z.number(),
  ok: z.number(),
  skipped: z.number(),
  results: z.array(bulkResultSchema),
});
export type BulkResult = z.infer<typeof bulkResultSchema>;
export type BulkOutcome = z.infer<typeof bulkSchema>;

export interface BulkExtendInput {
  requestId: string;
  clientIds: string[];
  productCode: string;
  months?: 1 | 3 | 6 | 12;
  until?: string;
  includeTrial: boolean;
  reason: string;
}
/** ДП-8: one request, the answer says per client what happened. Owner only. */
export const bulkExtend = (body: BulkExtendInput): Promise<BulkOutcome> =>
  request('POST', '/api/platform/entitlements/bulk-extend', { body, schema: bulkSchema });

export const BULK_EXTEND_MAX = 200;
