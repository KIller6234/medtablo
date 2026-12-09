// The automatic status schedule of an access (ДП-3), as pure rules.
//   trial | active --(day after the last day)--> past_due
//   past_due --(graceDays full Kyiv days later)--> suspended
//   suspended --(autoCloseAfterDays later, only when configured)--> closed
// Closed is final (decision of the owner); nothing here ever leaves it.
import type { EntitlementStatus } from '../../generated/prisma/enums.js';
import { endOfKyivDay, kyivDay, nextDay } from '../clients/dates.js';

export interface ScheduleOptions {
  /** Days a lapsed access stays `past_due` (full-featured, with a banner). */
  graceDays: number;
  /** Days after the end date a suspended access is closed automatically; null = never (manual). */
  autoCloseAfterDays: number | null;
}

/** Conservative defaults: 7 days of grace (ДП-3); closing stays a manual decision. */
export const DEFAULT_SCHEDULE: ScheduleOptions = { graceDays: 7, autoCloseAfterDays: null };

export interface ScheduleRow {
  status: EntitlementStatus;
  endsAt: Date | null;
}

type Step = { to: 'past_due' | 'suspended' | 'closed'; at: number };
const RANK: Record<EntitlementStatus, number> = {
  trial: 0,
  active: 0,
  past_due: 1,
  suspended: 2,
  closed: 3,
};
const TARGET_RANK = { past_due: 1, suspended: 2, closed: 3 } as const;

function addDays(day: string, days: number): string {
  let d = day;
  for (let i = 0; i < days; i += 1) d = nextDay(d);
  return d;
}

/** The first instant AFTER the Kyiv day that is `days` after the last day of the access. */
const after = (endsAt: Date, days: number): number =>
  endOfKyivDay(addDays(kyivDay(endsAt), days)).getTime() + 1;

/** The instant from which an access that ended at `endsAt` is suspended (after the grace days). */
export const suspensionAt = (endsAt: Date, graceDays: number): Date =>
  new Date(after(endsAt, graceDays));

function steps(endsAt: Date, o: ScheduleOptions): Step[] {
  const list: Step[] = [
    { to: 'past_due', at: endsAt.getTime() + 1 },
    { to: 'suspended', at: after(endsAt, o.graceDays) },
  ];
  if (o.autoCloseAfterDays !== null) {
    list.push({ to: 'closed', at: after(endsAt, o.autoCloseAfterDays) });
  }
  return list;
}

/** The status the access should have by now, or null when it already has it (or must not move). */
export function dueStatus(
  row: ScheduleRow,
  now: number,
  o: ScheduleOptions = DEFAULT_SCHEDULE,
): ScheduleRow['status'] | null {
  if (!row.endsAt || row.status === 'closed') return null;
  const due = steps(row.endsAt, o).filter(
    (s) => TARGET_RANK[s.to] > RANK[row.status] && s.at <= now,
  );
  return due.length ? due[due.length - 1]!.to : null;
}

/** The next automatic step in the future, for the card of the client. */
export function nextTransition(
  row: ScheduleRow,
  now: number,
  o: ScheduleOptions = DEFAULT_SCHEDULE,
): { to: Step['to']; at: Date } | null {
  if (!row.endsAt || row.status === 'closed') return null;
  const next = steps(row.endsAt, o).find((s) => TARGET_RANK[s.to] > RANK[row.status] && s.at > now);
  return next ? { to: next.to, at: new Date(next.at) } : null;
}
