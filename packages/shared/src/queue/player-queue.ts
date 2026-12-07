import { z } from 'zod';
import { MAX_CALL_TEXT, MAX_QUEUE_CALLS } from './normalize.js';

/**
 * The queue part of `/api/player/state` (7.2, ADR 0014). Absent = the queue is not enabled.
 * `ok=false` = the queue system does not answer (the board shows no calls; the schedule works).
 * `updatedAt` is the time this block last CHANGED, not of the last poll (a poll that changes
 * nothing must not invalidate the state cache of every screen).
 */
export const playerQueueSchema = z.object({
  ok: z.boolean(),
  updatedAt: z.string(),
  /** Already filtered for the screen's floor; upstream order, at most MAX_QUEUE_CALLS. */
  calls: z
    .array(
      z.object({
        ticket: z.string().max(MAX_CALL_TEXT * 2),
        cabinet: z.string().max(MAX_CALL_TEXT * 2),
      }),
    )
    .max(MAX_QUEUE_CALLS),
});
export type PlayerQueue = z.infer<typeof playerQueueSchema>;
