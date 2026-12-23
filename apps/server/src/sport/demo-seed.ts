// Demo club (ADR 0052): venues, sections and a week of sessions for an EXISTING organization (made with
// create-organization or db:seed). Development and demos only; the CLI refuses NODE_ENV=production.
import { demoSessions, DEMO_SECTIONS, DEMO_VENUES, SPORT_PRODUCT } from '@medtablo/shared';
import type { PrismaClient } from '../db.js';

/** The demo club is for an EMPTY organization: users, accesses or another template's rows mean a real client. */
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
  const [users, entitlements, groups, venues] = await Promise.all([
    db.user.count({ where }),
    db.entitlement.count({ where }),
    db.eduGroup.count({ where }),
    db.sportVenue.count({ where }),
  ]);
  if (users + entitlements + groups + venues > 0) {
    throw new DemoTargetRefusal(
      'sport-demo fills an empty organization only: this one already has users, accesses or timetable rows',
    );
  }
}

export interface SportDemoResult {
  seeded: boolean;
  /** The access to the product was granted (not when the organization already has an access of any product). */
  entitled: boolean;
  venues: number;
  sections: number;
  sessions: number;
}

/**
 * Idempotent: an organization that already has venues is left as the cabinet made it. The access to the
 * product `sport` is granted for a year only when the organization has none.
 */
export async function seedSportDemo(
  db: PrismaClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<SportDemoResult> {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (!org) throw new Error('Organization not found');
  if ((await db.sportVenue.count({ where: { organizationId } })) > 0) {
    return { seeded: false, entitled: false, venues: 0, sections: 0, sessions: 0 };
  }
  // A real club's accesses are never touched: the demo access is given only to an organization that has none.
  const entitled = (await db.entitlement.count({ where: { organizationId } })) === 0;
  if (entitled) {
    const endsAt = new Date(now);
    endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
    await db.entitlement.create({
      data: {
        organizationId,
        productCode: SPORT_PRODUCT,
        limits: { screens: 10, branches: 1, users: 10 },
        options: [],
        startsAt: now,
        endsAt,
        status: 'active',
        note: 'Демо-клуб',
        createdBy: 'system',
      },
    });
  }
  const sessions = demoSessions();
  await db.$transaction(async (tx) => {
    const venues = new Map<string, string>();
    for (const [i, v] of DEMO_VENUES.entries()) {
      const row = await tx.sportVenue.create({
        data: { organizationId, name: v.name, capacity: v.capacity, sortOrder: i },
        select: { id: true },
      });
      venues.set(v.name, row.id);
    }
    const sections = new Map<string, string>();
    for (const [i, s] of DEMO_SECTIONS.entries()) {
      const row = await tx.sportSection.create({
        data: {
          organizationId,
          name: s.name,
          ageMin: s.ageMin,
          ageMax: s.ageMax,
          level: s.level,
          sortOrder: i,
        },
        select: { id: true },
      });
      sections.set(s.name, row.id);
    }
    await tx.sportSession.createMany({
      data: sessions.map((s) => ({
        organizationId,
        sectionId: sections.get(s.section)!,
        venueId: venues.get(s.venue)!,
        weekday: s.weekday,
        startTime: s.startTime,
        endTime: s.endTime,
        coach: s.coach,
        week: s.week,
        note: s.note,
      })),
    });
  });
  return {
    seeded: true,
    entitled,
    venues: DEMO_VENUES.length,
    sections: DEMO_SECTIONS.length,
    sessions: sessions.length,
  };
}
