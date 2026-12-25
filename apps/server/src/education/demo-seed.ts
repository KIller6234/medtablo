// Demo school (ADR 0051): groups, bells and a timetable for an EXISTING organization (made with
// create-organization or db:seed). Development and demos only; the CLI refuses NODE_ENV=production.
import {
  DEMO_BELLS,
  DEMO_GROUPS,
  DEMO_HIGHER_BELLS,
  DEMO_HIGHER_CORPS,
  DEMO_HIGHER_GROUPS,
  demoHigherLessons,
  demoLessons,
  EDU_PRODUCT,
  type EduMode,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';
import { FIRST_BRANCH_ORDER } from '../switcher/active-branch.js';

/** The demo is for an EMPTY organization: users, accesses or timetable rows of any product mean a real client. */
export class DemoTargetRefusal extends Error {}

/**
 * Not lifted by `--force-dev` or `SEED_ALLOW`: those only say "this is a development database", they do not
 * say that this particular organization may be filled with demo data.
 */
export async function assertDemoTargetEmpty(
  db: PrismaClient,
  organizationId: string,
): Promise<void> {
  const where = { organizationId };
  const [users, entitlements, groups, venues, halls, stops, branches] = await Promise.all([
    db.user.count({ where }),
    db.entitlement.count({ where }),
    db.eduGroup.count({ where }),
    db.sportVenue.count({ where }),
    db.cultureVenue.count({ where }),
    db.transportStop.count({ where }),
    db.branch.count({ where }),
  ]);
  // More than one branch is a clinic that already works with corpuses or branches: never a demo target.
  if (users + entitlements + groups + venues + halls + stops + Math.max(0, branches - 1) > 0) {
    throw new DemoTargetRefusal(
      'education-demo fills an empty organization only: this one already has users, accesses or timetable rows',
    );
  }
}

export interface EducationDemoResult {
  /** The kind of institution that was filled. */
  mode?: EduMode;
  seeded: boolean;
  /** The access to the product was granted (not when the organization already has an access of any product). */
  entitled: boolean;
  groups: number;
  lessons: number;
}

/**
 * Idempotent: an organization that already has groups is left as the cabinet made it. The access to the
 * product `education` is granted for a year only when the organization has none.
 */
export async function seedEducationDemo(
  db: PrismaClient,
  organizationId: string,
  now: Date = new Date(),
  mode: EduMode = 'school',
): Promise<EducationDemoResult> {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (!org) throw new Error('Organization not found');
  if ((await db.eduGroup.count({ where: { organizationId } })) > 0) {
    return { seeded: false, entitled: false, groups: 0, lessons: 0 };
  }
  // The access and the data go in one transaction: a failure leaves a clinic with neither, never with one of them.
  return db.$transaction(async (tx) => seedInside(tx, organizationId, now, mode), {
    timeout: 60_000,
  });
}

type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

async function seedInside(
  db: Tx,
  organizationId: string,
  now: Date,
  mode: EduMode,
): Promise<EducationDemoResult> {
  // A real clinic's accesses are never touched: the demo access is given only to an organization that has none.
  const entitled = (await db.entitlement.count({ where: { organizationId } })) === 0;
  if (entitled) {
    const endsAt = new Date(now);
    endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
    await db.entitlement.create({
      data: {
        organizationId,
        productCode: EDU_PRODUCT,
        limits: { screens: 10, branches: mode === 'higher' ? 2 : 1, users: 10 },
        options: [],
        startsAt: now,
        endsAt,
        status: 'active',
        note: 'Демо-школа',
        createdBy: 'system',
      },
    });
  }
  if (mode === 'higher') return seedHigher(db, organizationId, entitled);
  const lessons = demoLessons();
  const tx = db;
  const ids = new Map<string, string>();
  for (const [i, name] of DEMO_GROUPS.entries()) {
    const g = await tx.eduGroup.create({
      data: { organizationId, name, sortOrder: i },
      select: { id: true },
    });
    ids.set(name, g.id);
  }
  await tx.eduBell.createMany({
    data: DEMO_BELLS.map((b) => ({ organizationId, ...b })),
  });
  await tx.eduLesson.createMany({
    data: lessons.map((l) => ({
      organizationId,
      groupId: ids.get(l.group)!,
      weekday: l.weekday,
      lessonNumber: l.lessonNumber,
      subject: l.subject,
      teacher: l.teacher,
      room: l.room,
      week: l.week,
    })),
  });

  return { seeded: true, entitled, groups: DEMO_GROUPS.length, lessons: lessons.length, mode };
}

/** Two corpuses (the first existing branch, or a new one, and "Корпус 2"), groups in each, pairs of two bells. */
async function seedHigher(
  db: Tx,
  organizationId: string,
  entitled: boolean,
): Promise<EducationDemoResult> {
  const lessons = demoHigherLessons();
  const tx = db;
  const have = await tx.branch.findMany({
    where: { organizationId },
    orderBy: FIRST_BRANCH_ORDER,
    take: 2,
    select: { id: true },
  });
  const ids = have.map((b) => b.id);
  // The first corpus is the oldest branch; a missing one is made now, the older first.
  for (const name of DEMO_HIGHER_CORPS.slice(ids.length)) {
    const b = await tx.branch.create({
      data: { organizationId, name, createdAt: new Date(Date.now() + ids.length) },
      select: { id: true },
    });
    ids.push(b.id);
  }
  const groupIds = new Map<string, { id: string; branchId: string }>();
  for (const [i, g] of DEMO_HIGHER_GROUPS.entries()) {
    const branchId = ids[g.corp]!;
    const row = await tx.eduGroup.create({
      data: { organizationId, branchId, name: g.name, sortOrder: i },
      select: { id: true },
    });
    groupIds.set(g.name, { id: row.id, branchId });
  }
  for (const branchId of ids) {
    await tx.eduBell.createMany({
      data: DEMO_HIGHER_BELLS.map((b) => ({ organizationId, branchId, ...b })),
    });
  }
  await tx.eduLesson.createMany({
    data: lessons.map((l) => ({
      organizationId,
      branchId: groupIds.get(l.group)!.branchId,
      groupId: groupIds.get(l.group)!.id,
      weekday: l.weekday,
      lessonNumber: l.lessonNumber,
      span: l.span,
      subject: l.subject,
      teacher: l.teacher,
      room: l.room,
      week: l.week,
    })),
  });
  await tx.eduSettings.upsert({
    where: { organizationId },
    create: { organizationId, mode: 'higher' },
    update: { mode: 'higher' },
  });

  return {
    seeded: true,
    entitled,
    groups: DEMO_HIGHER_GROUPS.length,
    lessons: lessons.length,
    mode: 'higher',
  };
}
