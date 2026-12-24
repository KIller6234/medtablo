// Demo station (ADR 0054): stops, routes and departures for an EXISTING, EMPTY organization (made with
// create-organization or db:seed). Development and demos only; the CLI refuses NODE_ENV=production.
import {
  TRANSPORT_DEMO_ROUTES,
  TRANSPORT_DEMO_STOPS,
  TRANSPORT_PRODUCT,
  transportDemoDepartures,
} from '@medtablo/shared';
import type { PrismaClient } from '../db.js';

/** The demo is for an EMPTY organization: users, accesses or another template's rows mean a real client. */
export class DemoTargetRefusal extends Error {}

type Counter = Pick<
  PrismaClient,
  | 'user'
  | 'entitlement'
  | 'eduGroup'
  | 'sportVenue'
  | 'cultureVenue'
  | 'transportStop'
  | 'transportRoute'
  | 'floor'
  | 'doctor'
  | 'screen'
  | 'branch'
>;

/**
 * Not lifted by `--force-dev` or `SEED_ALLOW`: those only say "this is a development database", they do not
 * say that this particular organization may be filled with demo data.
 */
export async function assertDemoTargetEmpty(db: Counter, organizationId: string): Promise<void> {
  const where = { organizationId };
  const counts = await Promise.all([
    db.user.count({ where }),
    db.entitlement.count({ where }),
    db.eduGroup.count({ where }),
    db.sportVenue.count({ where }),
    db.cultureVenue.count({ where }),
    db.transportStop.count({ where }),
    db.transportRoute.count({ where }),
    db.floor.count({ where }),
    db.doctor.count({ where }),
    db.screen.count({ where }),
    db.branch.count({ where }),
  ]);
  if (counts.reduce((a, b) => a + b, 0) > 0) {
    throw new DemoTargetRefusal(
      'transport-demo fills an empty organization only: this one already has users, accesses, floors, screens, branches or timetable rows',
    );
  }
}

export interface TransportDemoResult {
  seeded: boolean;
  /** The access to the product was granted (not when the organization already has an access of any product). */
  entitled: boolean;
  stops: number;
  routes: number;
  departures: number;
}

/**
 * The emptiness is checked again INSIDE the transaction that writes (a second run, or a cabinet that creates a
 * row meanwhile, cannot slip between the check and the write), and the access is created in that same
 * transaction: either the access and the rows exist, or neither does.
 */
export async function seedTransportDemo(
  db: PrismaClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<TransportDemoResult> {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { id: true },
  });
  if (!org) throw new Error('Organization not found');
  if ((await db.transportStop.count({ where: { organizationId } })) > 0) {
    return { seeded: false, entitled: false, stops: 0, routes: 0, departures: 0 };
  }
  const departures = transportDemoDepartures();
  const entitled = await db.$transaction(
    async (tx) => {
      await assertDemoTargetEmpty(tx, organizationId);
      const endsAt = new Date(now);
      endsAt.setUTCFullYear(endsAt.getUTCFullYear() + 1);
      await tx.entitlement.create({
        data: {
          organizationId,
          productCode: TRANSPORT_PRODUCT,
          limits: { screens: 10, branches: 1, users: 10 },
          options: [],
          startsAt: now,
          endsAt,
          status: 'active',
          note: 'Демо-станція',
          createdBy: 'system',
        },
      });
      const stops = new Map<string, string>();
      for (const [i, s] of TRANSPORT_DEMO_STOPS.entries()) {
        const row = await tx.transportStop.create({
          data: { organizationId, name: s.name, platforms: s.platforms, sortOrder: i },
          select: { id: true },
        });
        stops.set(s.name, row.id);
      }
      const routes = new Map<string, string>();
      for (const [i, r] of TRANSPORT_DEMO_ROUTES.entries()) {
        const row = await tx.transportRoute.create({
          data: {
            organizationId,
            name: r.name,
            carrier: r.carrier,
            kind: r.kind,
            destination: r.destination,
            sortOrder: i,
          },
          select: { id: true },
        });
        routes.set(r.name, row.id);
      }
      await tx.transportDeparture.createMany({
        data: departures.map((d) => ({
          organizationId,
          routeId: routes.get(d.route)!,
          stopId: stops.get(d.stop)!,
          platform: d.platform,
          days: d.days,
          time: d.time,
          arrive: d.arrive,
          status: d.status,
          delayMin: d.delayMin,
          note: d.note,
        })),
      });
      return true;
    },
    { isolationLevel: 'Serializable' },
  );
  return {
    seeded: true,
    entitled,
    stops: TRANSPORT_DEMO_STOPS.length,
    routes: TRANSPORT_DEMO_ROUTES.length,
    departures: departures.length,
  };
}
