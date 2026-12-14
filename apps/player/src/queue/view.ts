import { normalizeCabinet, type PlayerDoctor, type PlayerQueue } from '@medtablo/shared';

/** Calls shown in the strip; the rest is a "+N" (ADR 0014). */
export const MAX_SHOWN_CALLS = 6;

export type QueueCall = PlayerQueue['calls'][number];

/** The row badge is short: a long ticket is cut (the strip has it whole). */
export const BADGE_MAX_CHARS = 8;
export const badgeText = (ticket: string): string => {
  const cs = Array.from(ticket);
  return cs.length > BADGE_MAX_CHARS ? `${cs.slice(0, BADGE_MAX_CHARS - 1).join('')}…` : ticket;
};

export interface QueueView {
  shown: QueueCall[];
  more: number;
}

/**
 * What the strip draws. `null` = nothing: no queue, the queue system is silent (`ok=false`) or no
 * one is called. A cached state never reaches here (App passes `undefined` unless the state is
 * live): stale calls must never be shown.
 */
export function queueView(queue: PlayerQueue | undefined): QueueView | null {
  if (!queue || !queue.ok || queue.calls.length === 0) return null;
  return {
    shown: queue.calls.slice(0, MAX_SHOWN_CALLS),
    more: Math.max(0, queue.calls.length - MAX_SHOWN_CALLS),
  };
}

/** True when the queue is enabled but its system is silent (`ok=false`): the board shows a badge. */
export const queueUnavailable = (queue: PlayerQueue | undefined): boolean =>
  queue !== undefined && !queue.ok;

/**
 * Doctor id -> ticket for the badge next to the doctor's row. Cabinets are compared by the shared
 * normalisation ("Каб. 12А" = "12A"); an empty key never matches. Every call counts (not only the
 * six of the strip): the badge belongs to the row whether or not the strip had room.
 */
export function ticketsByDoctor(
  queue: PlayerQueue | undefined,
  doctors: readonly Pick<PlayerDoctor, 'id' | 'cabinet'>[],
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!queue || !queue.ok || queue.calls.length === 0) return out;
  const byCabinet = new Map<string, string>();
  for (const c of queue.calls) {
    const key = normalizeCabinet(c.cabinet);
    if (key !== '' && !byCabinet.has(key)) byCabinet.set(key, c.ticket);
  }
  for (const d of doctors) {
    const key = normalizeCabinet(d.cabinet);
    const ticket = key === '' ? undefined : byCabinet.get(key);
    if (ticket !== undefined) out.set(d.id, ticket);
  }
  return out;
}
