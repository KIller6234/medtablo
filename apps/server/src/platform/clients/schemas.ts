// Input of the client and access routes. Every change carries a `reason`; unknown keys are refused,
// and the organization always comes from the address, never from a body.
import {
  emailSchema,
  nfc,
  ORGANIZATION_LIMITS,
  orgText,
  UNSAFE_TEXT_ERROR,
  UNSAFE_TEXT_RE,
} from '@medtablo/shared';
import { z } from 'zod';
import { reasonSchema } from '../audit.js';
import { isDay } from './dates.js';
import { slugSchema } from './slug.js';

export const STATUSES = ['trial', 'active', 'past_due', 'suspended', 'closed'] as const;
export const OPTIONS = ['queue', 'widget', 'api', 'branding'] as const;
export const EXTEND_MONTHS = [1, 3, 6, 12] as const;
const INT4_MAX = 2_147_483_647;
const COUNT_MAX = 1_000_000;

/** Ids and product codes: nothing else exists, and a NUL byte must not reach the database. */
const code = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
const id = code(64);
const text = (max: number) =>
  nfc(
    z
      .string()
      .trim()
      .max(max)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR),
  );
const region = z.number().int().min(0).max(26);
const count = z.number().int().min(0).max(COUNT_MAX);
const day = z.string().refine(isDay, 'Некоректна дата');

export const clientParams = z.object({ id });
export const branchParams = z.object({ id, branchId: id });
export const accessParams = z.object({ id, entitlementId: id });

const page = z.coerce.number().int().min(1).max(100_000).default(1);

export const listQuery = z
  .object({
    search: z
      .string()
      .trim()
      .max(100)
      .transform((v) => v.normalize('NFC'))
      .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR)
      .optional(),
    product: code(32).optional(),
    status: z.enum(STATUSES).optional(),
    region: z.coerce.number().int().min(0).max(26).optional(),
    /** A partner id, or `none` for the clients of the platform itself (ADR 0050). */
    partner: z.union([z.literal('none'), id]).optional(),
    page,
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export const historyQuery = z.object({ page }).strict();

export const createClientBody = z
  .object({
    name: orgText(ORGANIZATION_LIMITS.name, 1),
    edrpou: z
      .string()
      .trim()
      .regex(/^([0-9]{8}|[0-9]{10})$/)
      .nullable()
      .default(null),
    region,
    /** Absent = the client has only the permanent address. */
    slug: slugSchema.optional(),
    contacts: z
      .object({
        person: text(100).optional(),
        phone: text(40).optional(),
        email: z.union([z.literal(''), z.email().max(254)]).optional(),
      })
      .strict()
      .default({}),
    reason: reasonSchema,
  })
  .strict();

const slug = slugSchema;

export const limitsBody = z
  .object({
    maxBranches: count.nullable(),
    maxScreens: count.nullable(),
    maxUsers: count.nullable(),
    slug: slug.nullable(),
    reason: reasonSchema,
  })
  .strict();

export const branchBody = z
  .object({
    name: text(120).pipe(z.string().min(1)),
    address: text(300),
    reason: reasonSchema,
  })
  .strict();

/** The first owner is invited by e-mail; the clinic is the address, never the body. */
export const ownerInvitationBody = z.object({ email: emailSchema, reason: reasonSchema }).strict();
export const reasonBody = z.object({ reason: reasonSchema }).strict();

export const ownerBody = z.object({ userId: id, reason: reasonSchema }).strict();

export const grantBody = z
  .object({
    productCode: code(32),
    planId: id.nullable(),
    kind: z.enum(['subscription', 'no_subscription']),
    status: z.enum(['trial', 'active']),
    startsOn: day,
    endsOn: day.nullable(),
    limits: z
      .object({ screens: count, branches: count, users: count, operators: count.optional() })
      .strict(),
    options: z.array(z.enum(OPTIONS)).max(OPTIONS.length),
    /** Empty = every branch. */
    branchIds: z.array(id).max(500),
    priceKop: z.number().int().min(0).max(INT4_MAX),
    discountPct: z.number().int().min(0).max(100),
    note: nfc(
      z
        .string()
        .trim()
        .max(2000)
        .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(/[\r\n\t]/g, '')), UNSAFE_TEXT_ERROR),
    ),
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => (v.kind === 'no_subscription') === (v.endsOn === null), {
    path: ['endsOn'],
    message: 'Вкажіть дату кінця (для «без підписки» її немає)',
  })
  .refine((v) => v.endsOn === null || v.endsOn >= v.startsOn, {
    path: ['endsOn'],
    message: 'Кінець раніше за початок',
  })
  .refine((v) => v.kind === 'subscription' || v.status === 'active', {
    path: ['status'],
    message: 'Доступ без підписки видається активним',
  });
export type GrantBody = z.output<typeof grantBody>;

/** `closed` is final and has its own route (owner, name typed, fresh code): never through this one. */
export const OPEN_STATUSES = ['trial', 'active', 'past_due', 'suspended'] as const;
export const statusBody = z
  .object({ status: z.enum(OPEN_STATUSES), reason: reasonSchema })
  .strict();

/** The name of the client as the operator typed it: the same as the card, or nothing happens. */
export const closeBody = z
  .object({ confirmName: z.string().min(1).max(200), reason: reasonSchema })
  .strict();

export const extendBody = z
  .object({
    months: z.literal(EXTEND_MONTHS).optional(),
    until: day.optional(),
    /** The end the operator saw: a second request from the same screen does not extend again. */
    currentEndsAt: z.iso.datetime(),
    /** The comment of the extension. */
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => (v.months === undefined) !== (v.until === undefined), {
    path: ['months'],
    message: 'Вкажіть або період, або дату',
  });
export type ExtendBody = z.output<typeof extendBody>;

/** ДП-8: extend the access of a group of clients (owner only). */
export const BULK_EXTEND_MAX = 200;
export const bulkExtendBody = z
  .object({
    /** One id per attempt: a repeat of the same request never extends a client twice. */
    requestId: z.uuid(),
    clientIds: z.array(id).min(1).max(BULK_EXTEND_MAX),
    productCode: code(32),
    months: z.literal(EXTEND_MONTHS).optional(),
    until: day.optional(),
    /** A trial is skipped unless the operator switches this on. */
    includeTrial: z.boolean().default(false),
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => (v.months === undefined) !== (v.until === undefined), {
    path: ['months'],
    message: 'Вкажіть або період, або дату',
  });
export type BulkExtendBody = z.output<typeof bulkExtendBody>;
