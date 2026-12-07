import { ALERT_CLEAR_DISPLAY_MS, type PlayerAlert } from '@medtablo/shared';
import { useEffect, useReducer } from 'react';

/** A clock this far ahead of `clearedAt` is a skew, not the future: the clear screen is not stretched by it. */
const CLEAR_FUTURE_SLACK_MS = 10_000;

export type AlertView = 'alarm' | 'clear' | 'none';

/**
 * What the board shows for an alert block at server time `nowMs` (the player's corrected clock):
 * a running alert -> the warning; within 60 s after the end -> "all clear"; otherwise the schedule.
 * Pure: a cached alert older than 30 min was already dropped by the session (ADR 0012), so
 * "clear" is never inferred from it.
 */
export function alertView(alert: PlayerAlert | undefined, nowMs: number): AlertView {
  if (!alert) return 'none';
  if (alert.level !== 'none') return 'alarm';
  const cleared = alert.clearedAt ? Date.parse(alert.clearedAt) : Number.NaN;
  if (!Number.isFinite(cleared)) return 'none';
  const elapsed = nowMs - cleared;
  return elapsed > -CLEAR_FUTURE_SLACK_MS && elapsed < ALERT_CLEAR_DISPLAY_MS ? 'clear' : 'none';
}

/** Milliseconds until a "clear" screen shown at `nowMs` ends; null when it is not shown. */
export function clearEndsIn(alert: PlayerAlert | undefined, nowMs: number): number | null {
  if (alertView(alert, nowMs) !== 'clear' || !alert?.clearedAt) return null;
  return Math.max(0, Date.parse(alert.clearedAt) + ALERT_CLEAR_DISPLAY_MS - nowMs);
}

/**
 * The view for the alert on screen. Re-renders by itself when the 60 s clear window ends (the
 * server sends nothing at that moment). `clock` must be a stable function (server time).
 */
export function useAlertView(alert: PlayerAlert | undefined, clock: () => number): AlertView {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const now = clock();
  const view = alertView(alert, now);
  const left = clearEndsIn(alert, now);
  useEffect(() => {
    if (left === null) return;
    const id = setTimeout(bump, left + 20);
    return () => clearTimeout(id);
  }, [left, alert?.clearedAt]);
  return view;
}
