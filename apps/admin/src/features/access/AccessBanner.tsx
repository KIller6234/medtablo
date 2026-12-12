import { t, tf } from '../../i18n/uk.js';
import type { AccessInfo } from './api.js';
import { useAccess } from './AccessProvider.js';
import styles from './Access.module.css';

const DAY_MS = 86_400_000;
const plural = new Intl.PluralRules('uk');
const DATE = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Days up to and including the last one; the end is the last instant of a Kyiv day. */
export function daysLeft(endsAt: string, now: number): number {
  const end = Date.parse(endsAt);
  return Number.isNaN(end) ? 0 : Math.max(0, Math.ceil((end - now) / DAY_MS));
}

const day = (iso: string | null): string => (iso ? DATE.format(new Date(iso)) : '');

function trialText(info: AccessInfo): string {
  const n = daysLeft(info.endsAt ?? '', Date.now());
  const form = plural.select(n);
  const key =
    form === 'one' ? 'access.trialOne' : form === 'few' ? 'access.trialFew' : 'access.trialMany';
  return tf(key, { days: n, date: day(info.endsAt) });
}

/**
 * The status of the access on top of the cabinet (ДП-4): trial days, grace period, view-only modes.
 * Reads the shared access (AccessProvider); no answer shows nothing (the cabinet works).
 */
export function AccessBanner() {
  const info = useAccess();

  if (!info) return null;
  let tone: 'info' | 'warn' | 'bad' | 'closed';
  let text: string;
  switch (info.status) {
    case 'trial':
      [tone, text] = ['info', trialText(info)];
      break;
    case 'past_due':
      [tone, text] = [
        'warn',
        tf('access.pastDue', { ended: day(info.endsAt), from: day(info.suspendsAt) }),
      ];
      break;
    case 'suspended':
      [tone, text] = ['bad', t('access.suspended')];
      break;
    case 'closed':
      return (
        <section
          aria-label={t('access.regionLabel')}
          className={`${styles.banner} ${styles.closedPanel}`}
          data-tone="closed"
        >
          <div role="status">
            <p className={styles.closedTitle}>{t('access.closedTitle')}</p>
            {info.endsAt ? (
              <p className={styles.text}>{tf('access.closedEnded', { date: day(info.endsAt) })}</p>
            ) : null}
            <p className={styles.text}>{t('access.closed')}</p>
            <p className={styles.text}>{t('access.closedBoards')}</p>
          </div>
        </section>
      );
    default:
      return null;
  }
  return (
    <section aria-label={t('access.regionLabel')} className={styles.banner} data-tone={tone}>
      <p role="status" className={styles.text}>
        {text}
      </p>
    </section>
  );
}
