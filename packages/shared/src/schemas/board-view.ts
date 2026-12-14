import { z } from 'zod';

/** Rows of the schedule per board page and the page-flip period (R1.7, "Вигляд"). */
export const BOARD_VIEW_LIMITS = {
  rowsMin: 3,
  rowsMax: 15,
  secondsMin: 5,
  secondsMax: 60,
} as const;

export const DEFAULT_BOARD_VIEW = { rowsPerPage: 7, pageSeconds: 10 } as const;

const rows = z.number().int().min(BOARD_VIEW_LIMITS.rowsMin).max(BOARD_VIEW_LIMITS.rowsMax);
const seconds = z
  .number()
  .int()
  .min(BOARD_VIEW_LIMITS.secondsMin)
  .max(BOARD_VIEW_LIMITS.secondsMax);

export const boardViewSchema = z.object({ rowsPerPage: rows, pageSeconds: seconds });
export type BoardView = z.infer<typeof boardViewSchema>;

/**
 * PUT body: the two numbers alone, under their own key (stored in `Settings.langRotation.boardView`);
 * `null` clears them back to "not set" (the board fills pages by height again).
 */
export const boardViewUpdateSchema = z
  .object({ boardView: boardViewSchema.strict().nullable() })
  .strict();
export type BoardViewUpdate = z.input<typeof boardViewUpdateSchema>;

/**
 * The explicitly saved value, or null = "not set" (the board then fills a page by the screen height).
 * A stored value may be anything (older data, manual edit): a bad part falls back to the default
 * number, but only when the key exists; no key = null.
 */
export function toBoardView(stored: unknown): BoardView | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const o = stored as Record<string, unknown>;
  const r = rows.safeParse(o.rowsPerPage);
  const s = seconds.safeParse(o.pageSeconds);
  return {
    rowsPerPage: r.success ? r.data : DEFAULT_BOARD_VIEW.rowsPerPage,
    pageSeconds: s.success ? s.data : DEFAULT_BOARD_VIEW.pageSeconds,
  };
}
