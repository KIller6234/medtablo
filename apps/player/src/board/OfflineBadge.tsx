import { useI18n } from '../i18n.js';
import { CLINIC_TZ } from './schedule.js';

const HHMM = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: CLINIC_TZ,
});

/** "HH:MM" of a timestamp in the clinic's time zone, like the clock in the header (whatever the device says). */
export const hhmm = (ms: number): string => HHMM.format(new Date(ms));

/**
 * "Офлайн з HH:MM": the schedule on screen is not live (saved copy, or the link is lost). Small and
 * in the bottom strip next to the page counter, so it never covers the table. The live region
 * stays in the page while empty, so a screen reader announces the text when it appears.
 */
export function OfflineBadge({ since }: { since: number | null }) {
  const { t } = useI18n();
  return (
    <div className="offline-badge" role="status" aria-live="polite">
      {since === null ? null : t('offlineSince', { time: hhmm(since) })}
    </div>
  );
}
