// Demo school (ADR 0051): groups, bells and a timetable for an EXISTING organization (made with
// create-organization or db:seed). Development and demos only; the CLI refuses NODE_ENV=production.
import { DEMO_BELLS, DEMO_GROUPS, demoLessons, EDU_PRODUCT } from '@medtablo/shared';
import type { PrismaClient } from '../db.js';

export interface EducationDemoResult {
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
): Promise<EducationDemoResult> {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (!org) throw new Error('Organization not found');
  if ((await db.eduGroup.count({ where: { organizationId } })) > 0) {
    return { seeded: false, entitled: false, groups: 0, lessons: 0 };
  }
  // A real clinic's accesses are never touched: the demo access is given only to an organization that has none.
  const entitled = (await db.entitlement.count({ where: { organizationId } })) === 0;
  if (entitled) {
    const endsAt = new Date(now);
    endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
    await db.entitlement.create({
      data: {
        organizationId,
        productCode: EDU_PRODUCT,
        limits: { screens: 10, branches: 1, users: 10 },
        options: [],
        startsAt: now,
        endsAt,
        status: 'active',
        note: 'Демо-школа',
        createdBy: 'system',
      },
    });
  }
  const lessons = demoLessons();
  await db.$transaction(async (tx) => {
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
  });
  return { seeded: true, entitled, groups: DEMO_GROUPS.length, lessons: lessons.length };
}
