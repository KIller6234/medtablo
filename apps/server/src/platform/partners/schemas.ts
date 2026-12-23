// Input of the partner routes. Unknown keys are refused; the partner is never a field: the staff
// routes name it in the address, the partner routes take it from the session (ADR 0050).
import { emailSchema, nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { z } from 'zod';
import { reasonSchema } from '../audit.js';
import { createClientBody } from '../clients/schemas.js';
import { isDay } from '../clients/dates.js';
import { BASE_MAX_KOP, RATE_MAX_BP } from './money.js';

const id = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
const code = z
  .string()
  .max(32)
  .regex(/^[A-Za-z0-9_-]+$/);
const safe = (max: number, min = 0) =>
  nfc(
    z
      .string()
      .trim()
      .min(min)
      .max(max)
      .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(/[\r\n\t]/g, '')), UNSAFE_TEXT_ERROR),
  );
const day = z.string().refine(isDay, 'Некоректна дата');
const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const partnerParams = z.object({ id });
export const partnerUserParams = z.object({ id, userId: id });
export const accrualParams = z.object({ id, accrualId: id });
export const clientParams = z.object({ id });

const quota = z.number().int().min(0).max(100_000);
const scheme = {
  rateKind: z.enum(['discount', 'commission']),
  /** Hundredths of a percent: 12.5 % is 1250. */
  rateBp: z.number().int().min(0).max(RATE_MAX_BP),
};

export const createPartnerBody = z
  .object({
    name: safe(200, 1),
    contactEmail: z.union([z.literal(''), emailSchema]).default(''),
    note: safe(1000).default(''),
    maxClients: quota,
    maxAccesses: z.number().int().min(0).max(1_000_000),
    ...scheme,
    reason: reasonSchema,
  })
  .strict();

export const updatePartnerBody = z
  .object({
    name: safe(200, 1).optional(),
    contactEmail: z.union([z.literal(''), emailSchema]).optional(),
    note: safe(1000).optional(),
    maxClients: quota.optional(),
    maxAccesses: z.number().int().min(0).max(1_000_000).optional(),
    rateKind: scheme.rateKind.optional(),
    rateBp: scheme.rateBp.optional(),
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => Object.keys(v).some((k) => k !== 'reason'), 'Вкажіть, що саме змінити');

export const reasonBody = z.object({ reason: reasonSchema }).strict();

export const addUserBody = z
  .object({ email: emailSchema, name: safe(100, 1), reason: reasonSchema })
  .strict();

/** `partnerId: null` takes the client from its partner. */
export const assignBody = z
  .object({ clientId: id, partnerId: id.nullable(), reason: reasonSchema })
  .strict();

export const accrualBody = z
  .object({
    clientId: id,
    entitlementId: id.nullable().default(null),
    /** Kopiykas: the sum of the sale the percentage is taken from. */
    baseKop: z.number().int().min(1).max(BASE_MAX_KOP),
    /** Absent = today in Kyiv. */
    accruedOn: day.optional(),
    reason: reasonSchema,
  })
  .strict();

export const accrualListQuery = z
  .object({
    status: z.enum(['accrued', 'paid', 'cancelled']).optional(),
    from: day.optional(),
    to: day.optional(),
    page,
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const reportQuery = z
  .object({ from: day.optional(), to: day.optional() })
  .strict()
  .refine((v) => !v.from || !v.to || v.from <= v.to, 'Кінець періоду раніше за початок');

export const listQuery = z
  .object({
    search: safe(100).optional(),
    status: z.enum(['active', 'suspended']).optional(),
    page,
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const partnerClientsQuery = z
  .object({
    search: safe(100).optional(),
    page,
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

/** A partner creates a client: no short address (the platform's decision), nothing about a partner. */
export const partnerCreateClientBody = createClientBody.omit({ slug: true });

/** A partner may give a trial of at most this many days from today; anything else is the platform's (ADR 0050). */
export const PARTNER_TRIAL_DAYS = 30;

/**
 * A partner grants a TRIAL by plan: limits, options and price come from the plan, not from the
 * partner; `active` (a paid access) and a longer term are decisions of the platform.
 */
export const partnerGrantBody = z
  .object({
    productCode: code,
    planId: id,
    status: z.literal('trial'),
    startsOn: day,
    endsOn: day,
    note: safe(2000).default(''),
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => v.endsOn >= v.startsOn, { path: ['endsOn'], message: 'Кінець раніше за початок' });

export const partnerOwnerInvitationBody = z
  .object({ email: emailSchema, reason: reasonSchema })
  .strict();

export type CreatePartnerBody = z.output<typeof createPartnerBody>;
export type UpdatePartnerBody = z.output<typeof updatePartnerBody>;
export type AccrualBody = z.output<typeof accrualBody>;
export type PartnerGrantBody = z.output<typeof partnerGrantBody>;
