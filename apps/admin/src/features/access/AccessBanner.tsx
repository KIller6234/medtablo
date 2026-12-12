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

const KYIV_YEAR = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', year: 'numeric' });
const SHORT = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
});

/** DD.MM within the current Kyiv year, DD.MM.YYYY otherwise (a far start must not look near). */
export function startDay(iso: string, now: number): string | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const sameYear = KYIV_YEAR.format(at) === KYIV_YEAR.format(now);
  return sameYear ? SHORT.format(at) : DATE.format(at);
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
  // A returning client whose new access has not started: view-only until the start (R1.3). The
  // server sets `startsAt` only then; `readOnly` is required too, so a stray date shows nothing.
  if (info.status !== 'closed' && info.readOnly && info.startsAt) {
    const date = startDay(info.startsAt, Date.now());
    return (
      <section aria-label={t('access.regionLabel')} className={styles.banner} data-tone="warn">
        <p role="status" className={styles.text}>
          {date ? tf('access.notStarted', { date }) : t('access.notStartedNoDate')}
        </p>
      </section>
    );
  }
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
    case 'closed': {
      const contact = [info.support?.email, info.support?.phone].filter(Boolean).join(', ');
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
            <p className={styles.text}>
              {contact ? tf('access.closedContact', { contact }) : t('access.closedAsk')}
            </p>
            <p className={styles.text}>{t('access.closedBoards')}</p>
          </div>
        </section>
      );
    }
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
