// Demo venue (ADR 0053): halls, events and the shows of a week for an EXISTING organization (made with
// create-organization or db:seed). Development and demos only; the CLI refuses NODE_ENV=production.
import {
  CULTURE_DEMO_EVENTS,
  CULTURE_DEMO_VENUES,
  CULTURE_PRODUCT,
  cultureDemoShows,
  kyivMoment,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';

/** The demo is for an EMPTY organization: users, accesses or another template's rows mean a real client. */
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
  const [users, entitlements, groups, sportVenues, venues, floors, doctors, screens, branches] =
    await Promise.all([
      db.user.count({ where }),
      db.entitlement.count({ where }),
      db.eduGroup.count({ where }),
      db.sportVenue.count({ where }),
      db.cultureVenue.count({ where }),
      db.floor.count({ where }),
      db.doctor.count({ where }),
      db.screen.count({ where }),
      db.branch.count({ where }),
    ]);
  if (
    users + entitlements + groups + sportVenues + venues + floors + doctors + screens + branches >
    0
  ) {
    throw new DemoTargetRefusal(
      'culture-demo fills an empty organization only: this one already has users, accesses, floors, screens, branches or timetable rows',
    );
  }
}

export interface CultureDemoResult {
  seeded: boolean;
  /** The access to the product was granted (not when the organization already has an access of any product). */
  entitled: boolean;
  venues: number;
  events: number;
  shows: number;
}

/**
 * Idempotent: an organization that already has halls is left as the cabinet made it. The access to the
 * product `culture` is granted for a year only when the organization has none. The shows are dated from the
 * Kyiv day of `now`.
 */
export async function seedCultureDemo(
  db: PrismaClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<CultureDemoResult> {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (!org) throw new Error('Organization not found');
  if ((await db.cultureVenue.count({ where: { organizationId } })) > 0) {
    return { seeded: false, entitled: false, venues: 0, events: 0, shows: 0 };
  }
  // A real venue's accesses are never touched: the demo access is given only to an organization that has none.
  const entitled = (await db.entitlement.count({ where: { organizationId } })) === 0;
  const shows = cultureDemoShows(kyivMoment(now.getTime()).date);
  await db.$transaction(async (tx) => {
    if (entitled) {
      const endsAt = new Date(now);
      endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
      await tx.entitlement.create({
        data: {
          organizationId,
          productCode: CULTURE_PRODUCT,
          limits: { screens: 10, branches: 1, users: 10 },
          options: [],
          startsAt: now,
          endsAt,
          status: 'active',
          note: 'Демо-заклад',
          createdBy: 'system',
        },
      });
    }
    const venues = new Map<string, string>();
    for (const [i, v] of CULTURE_DEMO_VENUES.entries()) {
      const row = await tx.cultureVenue.create({
        data: { organizationId, name: v.name, capacity: v.capacity, sortOrder: i },
        select: { id: true },
      });
      venues.set(v.name, row.id);
    }
    const events = new Map<string, string>();
    for (const [i, e] of CULTURE_DEMO_EVENTS.entries()) {
      const row = await tx.cultureEvent.create({
        data: {
          organizationId,
          title: e.title,
          kind: e.kind,
          ageLimit: e.ageLimit,
          durationMin: e.durationMin,
          sortOrder: i,
        },
        select: { id: true },
      });
      events.set(e.title, row.id);
    }
    await tx.cultureShow.createMany({
      data: shows.map((s) => ({
        organizationId,
        eventId: events.get(s.event)!,
        venueId: venues.get(s.venue)!,
        date: new Date(`${s.date}T00:00:00Z`),
        startTime: s.startTime,
        endTime: s.endTime,
        price: s.price,
        status: s.status,
        note: s.note,
      })),
    });
  });
  return {
    seeded: true,
    entitled,
    venues: CULTURE_DEMO_VENUES.length,
    events: CULTURE_DEMO_EVENTS.length,
    shows: shows.length,
  };
}
