import { ALERT_CLEAR_DISPLAY_MS, type PlayerAlert } from '@medtablo/shared';
import { serverNow } from '../serverClock.js';

let current: PlayerAlert | undefined;

/** The app reports the alert of the state on screen; the nightly reload asks `isQuiet` before it fires. */
export function reportAlert(alert: PlayerAlert | undefined): void {
  current = alert;
}

/** No alert on screen and not the 60 s "clear" screen: a reload would not hide a warning. */
export function isQuiet(nowMs: number = serverNow()): boolean {
  if (!current) return true;
  if (current.level !== 'none') return false;
  const cleared = current.clearedAt ? Date.parse(current.clearedAt) : NaN;
  return !(Number.isFinite(cleared) && nowMs - cleared < ALERT_CLEAR_DISPLAY_MS);
}
