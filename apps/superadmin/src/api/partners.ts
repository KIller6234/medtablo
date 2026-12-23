// СА-10 and the partner's own cabinet (ADR 0050). Server: apps/server/src/platform/partners.
import { z } from 'zod';
import { request } from './client.js';

const statusSchema = z.enum(['active', 'suspended']);
const kindSchema = z.enum(['discount', 'commission']);
const accrualStatusSchema = z.enum(['accrued', 'paid', 'cancelled']);
export type PartnerStatus = z.infer<typeof statusSchema>;
export type RateKind = z.infer<typeof kindSchema>;
export type AccrualStatus = z.infer<typeof accrualStatusSchema>;
export const ACCRUAL_STATUSES = accrualStatusSchema.options;
export const RATE_KINDS = kindSchema.options;

const usageSchema = z.object({ clients: z.number(), accesses: z.number() });
const partnerSchema = z.object({
  id: z.string(),
  name: z.string(),
  contactEmail: z.string(),
  note: z.string(),
  status: statusSchema,
  maxClients: z.number(),
  maxAccesses: z.number(),
  rateKind: kindSchema,
  rateBp: z.number(),
  rateText: z.string(),
  suspendedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Partner = z.infer<typeof partnerSchema>;

const listSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(partnerSchema.extend({ used: usageSchema, users: z.number() })),
});
export type PartnerList = z.infer<typeof listSchema>;

const optionsSchema = z.object({
  items: z.array(z.object({ id: z.string(), name: z.string(), status: statusSchema })),
});

const userSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  state: z.enum(['active', 'disabled', 'pending']),
});
export type PartnerUser = z.infer<typeof userSchema>;

const cardSchema = z.object({
  partner: partnerSchema,
  used: usageSchema,
  users: z.array(userSchema),
  clients: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      region: z.number(),
      createdAt: z.string(),
      accesses: z.number(),
    }),
  ),
});
export type PartnerCard = z.infer<typeof cardSchema>;

const issuedSchema = z.object({
  user: userSchema,
  link: z.string().optional(),
  expiresAt: z.string(),
  delivery: z.enum(['sent', 'failed', 'not_configured']),
});
export type IssuedLink = z.infer<typeof issuedSchema>;

const bucket = z.object({ count: z.number(), baseKop: z.number(), amountKop: z.number() });
const reportCore = {
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  clients: z.object({ total: z.number(), created: z.number() }),
  accessesGranted: z.number(),
  accruals: z.object({ accrued: bucket, paid: bucket, cancelled: bucket }),
  owedKop: z.number(),
};
const reportSchema = z.object(reportCore);
export type Report = z.infer<typeof reportSchema>;
export type Bucket = z.infer<typeof bucket>;

const allReportSchema = z.object({
  period: reportCore.period,
  items: z.array(
    z.object({
      ...reportCore,
      partner: z.object({
        id: z.string(),
        name: z.string(),
        status: statusSchema,
        rateKind: kindSchema,
        rateBp: z.number(),
      }),
    }),
  ),
  total: z.object({ accrued: bucket, paid: bucket, cancelled: bucket }),
});
export type AllReport = z.infer<typeof allReportSchema>;

const accrualSchema = z.object({
  id: z.string(),
  entitlementId: z.string().nullable(),
  productCode: z.string().nullable(),
  baseKop: z.number(),
  rateKind: kindSchema,
  rateBp: z.number(),
  amountKop: z.number(),
  status: accrualStatusSchema,
  source: z.string(),
  accruedOn: z.string(),
  reason: z.string(),
  paidAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  organization: z.object({ id: z.string(), name: z.string() }).nullable(),
  partner: z.object({ id: z.string(), name: z.string() }),
});
export type Accrual = z.infer<typeof accrualSchema>;
const accrualListSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(accrualSchema),
});
export type AccrualList = z.infer<typeof accrualListSchema>;

/** The partner's own view: no reason, no ids of access or payment, no source; the client may be gone. */
const ownAccrualSchema = z.object({
  id: z.string(),
  productCode: z.string().nullable(),
  baseKop: z.number(),
  rateKind: kindSchema,
  rateBp: z.number(),
  amountKop: z.number(),
  status: accrualStatusSchema,
  accruedOn: z.string(),
  paidAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
  organization: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type OwnAccrual = z.infer<typeof ownAccrualSchema>;
const ownAccrualListSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(ownAccrualSchema),
});

const PATH = '/api/platform/partners';
const one = (id: string) => `${PATH}/${encodeURIComponent(id)}`;
const withQuery = (path: string, params?: URLSearchParams) => {
  const text = params?.toString();
  return text ? `${path}?${text}` : path;
};
const get = <S extends z.ZodType>(path: string, schema: S, signal?: AbortSignal) =>
  request('GET', path, { schema, ...(signal ? { signal } : {}) });

// ---- the platform side ---------------------------------------------------------------------------
export const listPartners = (params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(PATH, params), listSchema, signal);
export const partnerOptions = (signal?: AbortSignal) =>
  get(`${PATH}/options`, optionsSchema, signal);
export const partnerCard = (id: string, signal?: AbortSignal) => get(one(id), cardSchema, signal);
export const partnerReport = (id: string, params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(`${one(id)}/report`, params), reportSchema, signal);
export const allPartnersReport = (params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(`${PATH}/report`, params), allReportSchema, signal);
export const partnerAccruals = (id: string, params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(`${one(id)}/accruals`, params), accrualListSchema, signal);

export interface PartnerInput {
  name: string;
  contactEmail: string;
  note: string;
  maxClients: number;
  maxAccesses: number;
  rateKind: RateKind;
  rateBp: number;
}

export const createPartner = (body: PartnerInput & { reason: string }) =>
  request('POST', PATH, { body, schema: z.object({ id: z.string() }) });
export const updatePartner = (id: string, body: Partial<PartnerInput> & { reason: string }) =>
  request('PATCH', one(id), { body });
export const suspendPartner = (id: string, reason: string) =>
  request('POST', `${one(id)}/suspend`, { body: { reason } });
export const restorePartner = (id: string, reason: string) =>
  request('POST', `${one(id)}/restore`, { body: { reason } });
export const deletePartner = (id: string, reason: string) =>
  request('POST', `${one(id)}/delete`, { body: { reason } });
export const assignClient = (clientId: string, partnerId: string | null, reason: string) =>
  request('POST', `/api/platform/clients/${encodeURIComponent(clientId)}/partner`, {
    body: { partnerId, reason },
  });

export const addPartnerUser = (id: string, body: { email: string; name: string; reason: string }) =>
  request('POST', `${one(id)}/users`, { body, schema: issuedSchema });
export const resetPartnerUser = (id: string, userId: string, reason: string) =>
  request('POST', `${one(id)}/users/${encodeURIComponent(userId)}/reset`, {
    body: { reason },
    schema: issuedSchema,
  });
export const setPartnerUserEnabled = (
  id: string,
  userId: string,
  enabled: boolean,
  reason: string,
) =>
  request(
    'POST',
    `${one(id)}/users/${encodeURIComponent(userId)}/${enabled ? 'enable' : 'disable'}`,
    {
      body: { reason },
    },
  );

export const createAccrual = (
  id: string,
  body: {
    clientId: string;
    entitlementId: string | null;
    baseKop: number;
    accruedOn?: string;
    reason: string;
  },
) =>
  request('POST', `${one(id)}/accruals`, {
    body,
    schema: z.object({ id: z.string(), amountKop: z.number() }),
  });
export const settleAccrual = (
  id: string,
  accrualId: string,
  to: 'paid' | 'cancel',
  reason: string,
) =>
  request('POST', `${one(id)}/accruals/${encodeURIComponent(accrualId)}/${to}`, {
    body: { reason },
  });

// ---- the partner's own cabinet -------------------------------------------------------------------
const OWN = '/api/platform/partner';
const overviewSchema = z.object({
  partner: z.object({
    id: z.string(),
    name: z.string(),
    quota: z.object({ maxClients: z.number(), maxAccesses: z.number() }),
    used: usageSchema,
    scheme: z.object({ kind: kindSchema, rateBp: z.number(), text: z.string() }),
  }),
});
export type Overview = z.infer<typeof overviewSchema>;

const myAccessSchema = z.object({
  id: z.string(),
  productCode: z.string(),
  productName: z.string(),
  planName: z.string().nullable(),
  status: z.enum(['trial', 'active', 'past_due', 'suspended', 'closed']),
  kind: z.string(),
  startsOn: z.string(),
  endsOn: z.string().nullable(),
  limits: z.object({ screens: z.number(), branches: z.number(), users: z.number() }),
  note: z.string(),
});
export type MyAccess = z.infer<typeof myAccessSchema>;

const myListSchema = z.object({
  total: z.number(),
  page: z.number(),
  pageSize: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      edrpou: z.string().nullable(),
      region: z.number(),
      createdAt: z.string(),
      accesses: z.array(
        z.object({ productCode: z.string(), status: z.string(), endsOn: z.string().nullable() }),
      ),
    }),
  ),
});
export type MyClientList = z.infer<typeof myListSchema>;

const myCardSchema = z.object({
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
  }),
  accesses: z.array(myAccessSchema),
});
export type MyClientCard = z.infer<typeof myCardSchema>;

const myOptionsSchema = z.object({
  today: z.string(),
  /** The last day a partner may end a trial on (today + trialDays). */
  maxEnd: z.string(),
  trialDays: z.number(),
  regions: z.array(z.string()),
  products: z.array(z.object({ code: z.string(), name: z.string() })),
  plans: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      productCodes: z.array(z.string()),
      period: z.enum(['month', 'year']),
      limits: z.object({ screens: z.number(), branches: z.number(), users: z.number() }),
      defaultOptions: z.array(z.string()),
    }),
  ),
});
export type MyOptions = z.infer<typeof myOptionsSchema>;

export const overview = (signal?: AbortSignal) => get(`${OWN}/overview`, overviewSchema, signal);
export const myClients = (params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(`${OWN}/clients`, params), myListSchema, signal);
export const myClient = (id: string, signal?: AbortSignal) =>
  get(`${OWN}/clients/${encodeURIComponent(id)}`, myCardSchema, signal);
export const myOptions = (signal?: AbortSignal) =>
  get(`${OWN}/clients/options`, myOptionsSchema, signal);
export const myReport = (params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(`${OWN}/report`, params), reportSchema, signal);
export const myAccruals = (params: URLSearchParams, signal?: AbortSignal) =>
  get(withQuery(`${OWN}/accruals`, params), ownAccrualListSchema, signal);

export const createMyClient = (body: {
  name: string;
  edrpou: string | null;
  region: number;
  contacts: { person?: string; phone?: string; email?: string };
  reason: string;
}) => request('POST', `${OWN}/clients`, { body, schema: z.object({ id: z.string() }) });
export const grantMyClient = (
  id: string,
  body: {
    productCode: string;
    planId: string;
    /** A partner gives a trial only (ADR 0050). */
    status: 'trial';
    startsOn: string;
    endsOn: string;
    note: string;
    reason: string;
  },
) => request('POST', `${OWN}/clients/${encodeURIComponent(id)}/entitlements`, { body });
export const inviteMyClientOwner = (id: string, body: { email: string; reason: string }) =>
  request('POST', `${OWN}/clients/${encodeURIComponent(id)}/owner-invitation`, { body });
