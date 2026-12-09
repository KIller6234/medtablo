import type { Screen } from '@medtablo/shared';
import { shownStatus, statusText } from './labels.js';
import styles from './Screens.module.css';

const svg = {
  width: 18,
  height: 18,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.4,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

/** Three different shapes: check in a circle, slashed circle, dashed circle. */
function Icon({ status }: { status: Screen['status'] }) {
  if (status === 'online') {
    return (
      <svg {...svg}>
        <circle cx="12" cy="12" r="9" />
        <path d="M8 12.5l3 3 5-6" />
      </svg>
    );
  }
  if (status === 'offline') {
    return (
      <svg {...svg}>
        <circle cx="12" cy="12" r="9" />
        <path d="M5.6 5.6l12.8 12.8" />
      </svg>
    );
  }
  return (
    <svg {...svg}>
      <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
    </svg>
  );
}

export function StatusBadge({ screen, nowIso }: { screen: Screen; nowIso: string }) {
  const shown = shownStatus(screen);
  return (
    <span
      className={`${styles.status} ${styles[shown]}`}
      data-status={shown}
      title={screen.lastSeenAt ?? undefined}
    >
      <Icon status={shown} />
      <span>{statusText(screen, nowIso)}</span>
    </span>
  );
}
