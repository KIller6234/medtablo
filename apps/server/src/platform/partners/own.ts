// What a partner does in its own cabinet (ADR 0050). EVERY function takes the partner id from the
// session (never from a request) and EVERY read of a client names it in the query itself, so a
// client of another partner, of nobody, or a missing one are the same 404.
import { ALERT_OBLASTS } from '@medtablo/shared';
import { z } from 'zod';
import type { Config } from '../../config.js';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../http-errors.js';
import { grantAccess } from '../clients/access.js';
import { notFound, type Change } from '../clients/context.js';
import { addDays, kyivDay } from '../clients/dates.js';
import { inviteOwner } from '../clients/owner-invitation.js';
import { createClient } from '../clients/service.js';
import type { FastifyRequest } from 'fastify';
import type { RecipientLimiter } from '../../users/invitation-limits.js';
import type { MailTransport } from '../../mail/index.js';
import type { PartnerInviteLimiter } from './invitation-limits.js';
import { assertRoomForAccess, assertRoomForClient, lockActivePartner, usageOf } from './quota.js';
import { PARTNER_TRIAL_DAYS } from './schemas.js';
import type * as s from './schemas.js';
import { rateText } from './money.js';

const LIMITS = z.object({
  screens: z.number().int().min(0),
  branches: z.number().int().min(0),
  users: z.number().int().min(0),
  operators: z.number().int().min(0).optional(),
});

/** The partner's own change: the journal row says `partner`. */
export const partnerChange = (change: Omit<Change, 'actorType'>): Change => ({
  ...change,
  actorType: 'partner',
});

export async function overview(db: PrismaClient, partnerId: string) {
  const partner = await db.partner.findUniqueOrThrow({ where: { id: partnerId } });
  const used = await usageOf(db, partnerId);
  return {
    partner: {
      id: partner.id,
      name: partner.name,
      quota: { maxClients: partner.maxClients, maxAccesses: partner.maxAccesses },
      used,
      scheme: {
        kind: partner.rateKind,
        rateBp: partner.rateBp,
        text: `${rateText(partner.rateBp)} %`,
      },
    },
  };
}

/** The one place that names the ownership condition of a client. */
const mine = (partnerId: string, id?: string): Prisma.OrganizationWhereInput => ({
  partnerId,
  deletedAt: null,
  ...(id === undefined ? {} : { id }),
});

export async function listClients(
  db: PrismaClient,
  partnerId: string,
  q: z.output<typeof s.partnerClientsQuery>,
) {
  const where: Prisma.OrganizationWhereInput = {
    ...mine(partnerId),
    ...(q.search
      ? {
          OR: [
            { name: { contains: q.search.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } },
            { edrpou: { startsWith: q.search.replace(/[\\%_]/g, '\\$&') } },
          ],
        }
      : {}),
  };
  const [total, rows] = await Promise.all([
    db.organization.count({ where }),
    db.organization.findMany({
      where,
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.pageSize,
      take: q.pageSize,
      select: {
        id: true,
        name: true,
        edrpou: true,
        region: true,
        createdAt: true,
        entitlements: {
          where: { status: { not: 'closed' } },
          orderBy: [{ productCode: 'asc' }, { createdAt: 'desc' }],
          select: { productCode: true, status: true, endsAt: true },
        },
      },
    }),
  ]);
  return {
    total,
    page: q.page,
    pageSize: q.pageSize,
    items: rows.map(({ entitlements, ...o }) => ({
      ...o,
      accesses: entitlements.map((e) => ({
        productCode: e.productCode,
        status: e.status,
        endsOn: e.endsAt ? kyivDay(e.endsAt) : null,
      })),
    })),
  };
}

export async function clientCard(db: PrismaClient, partnerId: string, id: string) {
  const org = await db.organization.findFirst({
    where: mine(partnerId, id),
    select: { id: true, name: true, edrpou: true, region: true, contacts: true, createdAt: true },
  });
  if (!org) throw notFound();
  const [accesses, people] = await Promise.all([
    db.entitlement.findMany({
      where: { organizationId: org.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        productCode: true,
        status: true,
        kind: true,
        startsAt: true,
        endsAt: true,
        limits: true,
        note: true,
        createdBy: true,
        product: { select: { name: true } },
        plan: { select: { name: true } },
      },
    }),
    db.platformUser.findMany({ where: { partnerId }, select: { id: true } }),
  ]);
  const ours = new Set(people.map((u) => u.id));
  return {
    client: org,
    accesses: accesses.map(
      ({ startsAt, endsAt, product, plan, limits, note, createdBy, ...a }) => ({
        ...a,
        // Only the three limits the partner sells by; the operator limit and any other key stay inside.
        limits: shownLimits(limits),
        // A note is shown only when a login of this partner wrote it: the platform's notes are internal.
        note: ours.has(createdBy) ? note : '',
        productName: product.name,
        planName: plan?.name ?? null,
        startsOn: kyivDay(startsAt),
        endsOn: endsAt ? kyivDay(endsAt) : null,
      }),
    ),
  };
}

function shownLimits(raw: unknown): { screens: number; branches: number; users: number } {
  const parsed = LIMITS.safeParse(raw);
  return parsed.success
    ? { screens: parsed.data.screens, branches: parsed.data.branches, users: parsed.data.users }
    : { screens: 0, branches: 0, users: 0 };
}

/** Products on sale and the plans of them: what a partner can sell. */
export async function options(db: PrismaClient, now: number) {
  const [products, plans] = await Promise.all([
    db.product.findMany({
      where: { status: 'on_sale' },
      orderBy: { createdAt: 'asc' },
      select: { code: true, name: true },
    }),
    db.plan.findMany({
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        productCodes: true,
        period: true,
        limits: true,
        defaultOptions: true,
      },
    }),
  ]);
  const codes = new Set(products.map((p) => p.code));
  return {
    today: kyivDay(now),
    maxEnd: addDays(kyivDay(now), PARTNER_TRIAL_DAYS),
    trialDays: PARTNER_TRIAL_DAYS,
    regions: ALERT_OBLASTS,
    products,
    plans: plans
      .filter((p) => p.productCodes.some((c) => codes.has(c)))
      .map((p) => ({ ...p, limits: shownLimits(p.limits) })),
  };
}

export function createOwnClient(
  db: PrismaClient,
  change: Change,
  partnerId: string,
  body: z.output<typeof s.partnerCreateClientBody>,
) {
  return createClient(
    db,
    partnerChange(change),
    { ...body, slug: undefined },
    {
      id: partnerId,
      inTx: async (tx) => assertRoomForClient(tx, await lockActivePartner(tx, partnerId)),
    },
  );
}

export async function grantOwn(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  partnerId: string,
  clientId: string,
  body: z.output<typeof s.partnerGrantBody>,
) {
  const today = kyivDay(clock());
  if (body.startsOn < today) {
    throw new AppError(400, 'start_in_past', 'Початок доступу не може бути в минулому');
  }
  if (body.endsOn > addDays(today, PARTNER_TRIAL_DAYS)) {
    throw new AppError(
      400,
      'end_too_far',
      `Партнер може видати лише пробний доступ не довше ${PARTNER_TRIAL_DAYS} днів від сьогодні`,
    );
  }
  const plan = await db.plan.findUnique({ where: { id: body.planId } });
  if (!plan?.productCodes.includes(body.productCode)) {
    throw new AppError(400, 'unknown_plan', 'Такого тарифу для продукту немає');
  }
  const parsedLimits = LIMITS.safeParse(plan.limits);
  if (!parsedLimits.success) {
    throw new AppError(
      409,
      'plan_unusable',
      'Ліміти цього тарифу задано некоректно: зверніться до адміністрації платформи',
    );
  }
  const limits = parsedLimits.data;
  const made = await grantAccess(
    db,
    clock,
    partnerChange(change),
    clientId,
    {
      productCode: body.productCode,
      planId: plan.id,
      kind: 'subscription',
      status: body.status,
      startsOn: body.startsOn,
      endsOn: body.endsOn,
      limits,
      options: plan.defaultOptions.filter((o): o is 'queue' | 'widget' | 'api' | 'branding' =>
        ['queue', 'widget', 'api', 'branding'].includes(o),
      ),
      branchIds: [],
      priceKop: plan.priceKop,
      discountPct: 0,
      note: body.note,
      reason: body.reason,
    },
    async (tx) => {
      // Ownership first, in the transaction: a foreign client is a 404 and takes no quota.
      const own = await tx.organization.findFirst({
        where: mine(partnerId, clientId),
        select: { id: true },
      });
      if (!own) throw notFound();
      await assertRoomForAccess(tx, await lockActivePartner(tx, partnerId));
    },
  );
  return made;
}

export interface InviteDeps {
  config: Config;
  transport: MailTransport;
  recipients: RecipientLimiter;
  partnerInvites: PartnerInviteLimiter;
  log: FastifyRequest['log'];
}

/**
 * The first owner of the clinic of THIS partner. The mail says it comes from the partner, not from
 * the platform. The ownership and the partner's state are checked INSIDE the invitation's
 * transaction, under the lock of the client and of the partner.
 */
export async function inviteClinicOwner(
  db: PrismaClient,
  deps: InviteDeps,
  now: Date,
  change: Change,
  partnerId: string,
  clientId: string,
  email: string,
) {
  const { partnerInvites, ...mail } = deps;
  const partner = await db.partner.findUnique({ where: { id: partnerId }, select: { name: true } });
  if (!partner) throw notFound();
  partnerInvites.check(partnerId, email);
  const issued = await inviteOwner({ db, ...mail }, now, partnerChange(change), clientId, email, {
    inviter: `Партнер «${partner.name}»`,
    inviterEn: `Partner “${partner.name}”`,
    inTx: async (tx) => {
      const own = await tx.organization.findFirst({
        where: mine(partnerId, clientId),
        select: { id: true },
      });
      if (!own) throw notFound();
      await lockActivePartner(tx, partnerId);
    },
  });
  partnerInvites.record(partnerId, email);
  return issued;
}
