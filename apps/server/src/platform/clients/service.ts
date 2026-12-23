// Clients of the platform (СА-2): list, creation, card, history, caps and address, branches and the
// clinic owner. `db` is the unscoped client: every query names the organization.
import { ALERT_OBLASTS, DEFAULT_LANG_ROTATION } from '@medtablo/shared';
import type { z } from 'zod';
import type { PrismaClient } from '../../db.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { endSupportSessionsWhere } from '../../auth/impersonation.js';
import { AppError } from '../../http-errors.js';
import { forOrganization, NOOP_HOOKS } from '../../tenant.js';
import { isUniqueViolation, withConflictRetry } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import {
  CLIENT_PRODUCT,
  createEntitlements,
  invalidateEntitlements,
} from '../entitlements/index.js';
import { accessView } from './access.js';
import { conflict, findClient, notFound, type Change } from './context.js';
import { kyivDay } from './dates.js';
import type * as schemas from './schemas.js';

type ListQuery = z.output<typeof schemas.listQuery>;
type CreateBody = z.output<typeof schemas.createClientBody>;
type LimitsBody = z.output<typeof schemas.limitsBody>;
type BranchBody = z.output<typeof schemas.branchBody>;

/** LIKE wildcards typed by the operator are plain text. */
const literal = (value: string) => value.replace(/[\\%_]/g, '\\$&');

export async function listClients(db: PrismaClient, q: ListQuery) {
  // Closed accesses are history: they match only when asked for.
  const status: Prisma.EntitlementWhereInput['status'] = q.status ?? { not: 'closed' };
  const product = q.product ? { productCode: q.product } : {};
  const where: Prisma.OrganizationWhereInput = {
    deletedAt: null,
    ...(q.region === undefined ? {} : { region: q.region }),
    ...(q.partner === undefined ? {} : { partnerId: q.partner === 'none' ? null : q.partner }),
    ...(q.product || q.status ? { entitlements: { some: { ...product, status } } } : {}),
    ...(q.search
      ? {
          OR: [
            { name: { contains: literal(q.search), mode: 'insensitive' } },
            { edrpou: { startsWith: literal(q.search) } },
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
        partner: { select: { id: true, name: true } },
        // Unpaired screens (no token) do not use the screen limit.
        _count: { select: { screens: { where: { tokenHash: { not: null } } } } },
        entitlements: {
          // The open accesses; for status=closed the latest closed one of each product.
          where:
            q.status === 'closed'
              ? { ...product, status: 'closed' }
              : { status: { not: 'closed' } },
          orderBy: [{ productCode: 'asc' }, { createdAt: 'desc' }, { id: 'desc' }],
          distinct: ['productCode'],
          select: { productCode: true, status: true, kind: true, endsAt: true },
        },
      },
    }),
  ]);
  return {
    total,
    page: q.page,
    pageSize: q.pageSize,
    items: rows.map(({ _count, entitlements, ...o }) => ({
      ...o,
      screens: _count.screens,
      accesses: entitlements.map(({ endsAt, ...e }) => ({
        ...e,
        endsOn: endsAt ? kyivDay(endsAt) : null,
      })),
    })),
  };
}

/** What the filters and forms of the superadmin offer. */
export async function formOptions(db: PrismaClient, now: number) {
  const [products, plans] = await Promise.all([
    db.product.findMany({
      orderBy: { createdAt: 'asc' },
      select: { code: true, name: true, status: true },
    }),
    db.plan.findMany({
      orderBy: [{ name: 'asc' }, { priceKop: 'asc' }],
      select: {
        id: true,
        name: true,
        productCodes: true,
        priceKind: true,
        period: true,
        priceKop: true,
        limits: true,
        defaultOptions: true,
      },
    }),
  ]);
  return { today: kyivDay(now), regions: ALERT_OBLASTS, products, plans };
}

/**
 * What the cabinet and the boards expect of every organization: its settings row (alerts of the
 * client's region from the first screen) and the built-in languages. Shared with the
 * create-organization command.
 */
export async function initOrganization(
  tx: Prisma.TransactionClient,
  organizationId: string,
  region: number,
): Promise<void> {
  await tx.settings.create({
    data: {
      organizationId,
      langRotation: {
        langs: [...DEFAULT_LANG_ROTATION.langs],
        seconds: DEFAULT_LANG_ROTATION.seconds,
      },
      alerts: { oblast: region },
      queue: {},
    },
  });
  await tx.language.createMany({
    data: [
      { organizationId, code: 'uk', name: 'Українська', builtin: true },
      { organizationId, code: 'en', name: 'English', builtin: true },
    ],
  });
}

const slugTaken = () => conflict('slug_taken', 'Така адреса вже зайнята іншим клієнтом');

/**
 * A new organization gets what the cabinet and the boards expect of every one: its settings row
 * (alerts of the client's region from the first screen) and the built-in languages. The uuid is the
 * database's default. A short address exists only when the operator typed one. Floors, users and
 * screens are added by the clinic.
 */
export async function createClient(
  db: PrismaClient,
  change: Change,
  body: CreateBody,
  /** A partner's own client (ADR 0050): the owner of the row and a check run inside the transaction. */
  partner?: { id: string; inTx: (tx: Prisma.TransactionClient) => Promise<void> },
) {
  const contacts = Object.fromEntries(Object.entries(body.contacts).filter(([, v]) => v));
  const data = {
    name: body.name,
    edrpou: body.edrpou,
    region: body.region,
    contacts,
    ...(body.slug ? { slug: body.slug } : {}),
    ...(partner ? { partnerId: partner.id } : {}),
  };
  try {
    return await db.$transaction(async (tx) => {
      await partner?.inTx(tx);
      const { id } = await tx.organization.create({ data, select: { id: true } });
      await initOrganization(tx, id, body.region);
      await writePlatformAudit(tx, {
        ...change,
        action: 'client.create',
        entity: 'organization',
        entityId: id,
        organizationId: id,
        // The journal cannot be erased: which contacts were set, never their values.
        after: { ...data, contacts: Object.keys(contacts) },
      });
      return { id };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw slugTaken();
    throw err;
  }
}

export async function clientCard(
  db: PrismaClient,
  id: string,
  base: { publicUrl: string | undefined; cabinetBasePath: string },
) {
  const org = await findClient(db, id);
  const organizationId = org.id;
  const [entitlements, branches, screens, users] = await Promise.all([
    db.entitlement.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { product: { select: { name: true } }, plan: { select: { name: true } } },
    }),
    db.branch.findMany({
      where: { organizationId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, address: true },
    }),
    // Explicit columns: never the pairing code or the token hash.
    db.screen.findMany({
      where: { organizationId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        branchId: true,
        lastSeenAt: true,
        tokenHash: true, // only to tell paired from unpaired; removed below
        floor: { select: { number: true } },
      },
    }),
    db.user.findMany({
      where: { organizationId },
      orderBy: { login: 'asc' },
      select: { id: true, login: true, name: true, role: true },
    }),
  ]);
  const address = (segment: string | null) =>
    base.publicUrl && segment ? `${base.publicUrl}${base.cabinetBasePath}/${segment}` : null;
  return {
    client: {
      id: org.id,
      name: org.name,
      edrpou: org.edrpou,
      region: org.region,
      contacts: org.contacts,
      createdAt: org.createdAt,
      uuid: org.uuid,
      slug: org.slug,
      maxBranches: org.maxBranches,
      maxScreens: org.maxScreens,
      maxUsers: org.maxUsers,
      partnerId: org.partnerId,
    },
    addresses: { uuid: address(org.uuid), slug: address(org.slug) },
    accesses: entitlements.map((e) => ({
      ...accessView(e),
      id: e.id,
      productName: e.product.name,
      planName: e.plan?.name ?? null,
    })),
    branches,
    screens: screens.map(({ floor, tokenHash, ...s }) => ({
      ...s,
      paired: tokenHash !== null,
      floor: floor?.number ?? null,
    })),
    users,
  };
}

const HISTORY_PAGE = 50;
/** What the card shows to every platform role (ADR 0017): changes of the client, no sign-ins. */
const HISTORY_ACTIONS = [
  'client.create',
  'client.limits',
  'client.owner',
  'branch.create',
  'branch.update',
];

export async function clientHistory(db: PrismaClient, id: string, page: number) {
  await findClient(db, id);
  const where: Prisma.AuditLogWhereInput = {
    organizationId: id,
    actorType: { in: ['platform', 'partner'] },
    OR: [{ action: { startsWith: 'entitlement.' } }, { action: { in: HISTORY_ACTIONS } }],
  };
  const [total, rows] = await Promise.all([
    db.auditLog.count({ where }),
    db.auditLog.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * HISTORY_PAGE,
      take: HISTORY_PAGE,
      select: {
        id: true,
        createdAt: true,
        actor: true,
        action: true,
        entityId: true,
        reason: true,
        before: true,
        after: true,
      },
    }),
  ]);
  return {
    total,
    page,
    pageSize: HISTORY_PAGE,
    items: rows.map(({ createdAt, ...r }) => ({ ...r, at: createdAt })),
  };
}

export async function setLimits(db: PrismaClient, change: Change, id: string, body: LimitsBody) {
  const after = {
    maxBranches: body.maxBranches,
    maxScreens: body.maxScreens,
    maxUsers: body.maxUsers,
    slug: body.slug,
  };
  let changed: boolean;
  try {
    changed = await db.$transaction(async (tx) => {
      const org = await findClient(tx, id);
      const before = {
        maxBranches: org.maxBranches,
        maxScreens: org.maxScreens,
        maxUsers: org.maxUsers,
        slug: org.slug,
      };
      const keys = Object.keys(after) as (keyof typeof after)[];
      if (keys.every((k) => before[k] === after[k])) return false;
      await tx.organization.update({ where: { id }, data: after });
      await writePlatformAudit(tx, {
        ...change,
        action: 'client.limits',
        entity: 'organization',
        entityId: id,
        organizationId: id,
        before,
        after,
      });
      return true;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw slugTaken();
    throw err;
  }
  if (changed) invalidateEntitlements(id);
}

/** Serializable, so two creations at once cannot both pass the branch limit (ДП-6). */
export async function createBranch(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  organizationId: string,
  body: BranchBody,
) {
  const entitlements = createEntitlements({ db, clock });
  await findClient(db, organizationId);
  await entitlements.preload(organizationId);
  const data = { name: body.name, address: body.address };
  const created = await withConflictRetry(() =>
    db.$transaction(
      async (tx) => {
        const scoped = forOrganization(db, organizationId, NOOP_HOOKS);
        const limit = await entitlements.check(organizationId, CLIENT_PRODUCT, 'limit:branches', {
          db: {
            screen: scoped.screen,
            user: scoped.user,
            branch: { count: () => tx.branch.count({ where: { organizationId } }) },
          },
        });
        if (!limit.ok && limit.reason === 'limit_reached') {
          throw new AppError(
            409,
            'limit_reached',
            `Ліміт філій клієнта: ${limit.limit}. Змініть ліміт або доступ.`,
          );
        }
        const { id } = await tx.branch.create({
          data: { ...data, organizationId },
          select: { id: true },
        });
        await writePlatformAudit(tx, {
          ...change,
          action: 'branch.create',
          entity: 'branch',
          entityId: id,
          organizationId,
          after: data,
        });
        return { id };
      },
      { isolationLevel: 'Serializable' },
    ),
  );
  invalidateEntitlements(organizationId);
  return created;
}

export async function updateBranch(
  db: PrismaClient,
  change: Change,
  organizationId: string,
  branchId: string,
  body: BranchBody,
) {
  const after = { name: body.name, address: body.address };
  const changed = await db.$transaction(async (tx) => {
    await findClient(tx, organizationId);
    const before = await tx.branch.findFirst({
      where: { id: branchId, organizationId },
      select: { name: true, address: true },
    });
    if (!before) throw notFound('Філію не знайдено');
    if (before.name === after.name && before.address === after.address) return false;
    await tx.branch.updateMany({ where: { id: branchId, organizationId }, data: after });
    await writePlatformAudit(tx, {
      ...change,
      action: 'branch.update',
      entity: 'branch',
      entityId: branchId,
      organizationId,
      before,
      after,
    });
    return true;
  });
  if (changed) invalidateEntitlements(organizationId);
}

/**
 * Appoints the clinic owner from its administrators (ADR 0018): the first one, or a transfer by the
 * platform. The previous owner becomes an administrator; both sign in again.
 */
export async function appointOwner(
  db: PrismaClient,
  change: Change,
  organizationId: string,
  userId: string,
) {
  await withConflictRetry(() =>
    db.$transaction(
      async (tx) => {
        await findClient(tx, organizationId);
        const select = { id: true, login: true, role: true } as const;
        const next = await tx.user.findFirst({ where: { id: userId, organizationId }, select });
        if (!next) throw notFound('Користувача не знайдено');
        if (next.role === 'owner') {
          throw conflict('already_owner', 'Цей користувач уже власник');
        }
        if (next.role !== 'admin') {
          throw conflict('not_admin', 'Власником можна призначити лише адміністратора клініки');
        }
        const previous = await tx.user.findFirst({
          where: { organizationId, role: 'owner' },
          select,
        });
        // Demoted first: one owner per organization is a database rule.
        if (previous) {
          await tx.user.updateMany({
            where: { id: previous.id, organizationId },
            data: { role: 'admin' },
          });
        }
        await tx.user.updateMany({
          where: { id: next.id, organizationId },
          data: { role: 'owner' },
        });
        const affected = [next.id, ...(previous ? [previous.id] : [])];
        const sessions = { organizationId, userId: { in: affected } };
        await tx.session.deleteMany({ where: { ...sessions, impersonatedBy: null } });
        await endSupportSessionsWhere(tx, sessions, null);
        await writePlatformAudit(tx, {
          ...change,
          action: 'client.owner',
          entity: 'user',
          entityId: next.id,
          organizationId,
          before: { ownerUserId: previous?.id ?? null, ownerLogin: previous?.login ?? null },
          after: { ownerUserId: next.id, ownerLogin: next.login },
        });
      },
      { isolationLevel: 'Serializable' },
    ),
  );
}
