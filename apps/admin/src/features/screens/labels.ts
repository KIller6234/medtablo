import type { Floor, Screen, ScreenMode } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';

const MODE_KEY = {
  schedule: 'screens.modeSchedule',
  alert: 'screens.modeAlert',
  clear: 'screens.modeClear',
  stale: 'screens.modeStale',
} as const satisfies Record<ScreenMode, Parameters<typeof t>[0]>;

export const modeLabel = (m: ScreenMode): string => t(MODE_KEY[m]);

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** "14:32", or "05.01 14:32" when it was not on the same day as `now`. */
export function formatSeen(iso: string, nowIso: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  if (dayKey(at) === dayKey(new Date(nowIso))) return time;
  const day = at.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
  return `${day} ${time}`;
}

/** Status as text (never colour alone): "Онлайн", "Немає зв’язку з 14:32", "Ще не підключався". */
export function statusText(s: Screen, nowIso: string): string {
  if (!s.paired) return t('screens.statusUnpaired');
  if (s.status === 'online') return t('screens.statusOnline');
  if (s.status === 'never' || !s.lastSeenAt) return t('screens.statusNever');
  return tf('screens.statusOffline', { time: formatSeen(s.lastSeenAt, nowIso) });
}

/** The one place that writes a floor as text: "Поверх 1, Перший" or "Поверх 2". */
export const floorLabel = (f: Pick<Floor, 'number' | 'name'>): string =>
  f.name
    ? tf('screens.floorLabelNamed', { n: f.number, name: f.name })
    : tf('screens.floorLabel', { n: f.number });

export function floorText(floorId: string | null, floors: Floor[] | undefined): string {
  if (floorId === null) return t('screens.allFloors');
  const f = floors?.find((x) => x.id === floorId);
  return f ? floorLabel(f) : t('common.dash');
}

const RANK: Record<Screen['status'], number> = { offline: 0, never: 1, online: 2 };

/** An unpaired screen is shown (and sorted) like one that never connected. */
export const shownStatus = (s: Screen): Screen['status'] => (s.paired ? s.status : 'never');

/** Offline first (needs attention), then never connected, then online; by name within a group. */
export const sortScreens = (items: Screen[]): Screen[] =>
  [...items].sort(
    (a, b) =>
      RANK[shownStatus(a)] - RANK[shownStatus(b)] ||
      a.name.localeCompare(b.name, 'uk') ||
      a.id.localeCompare(b.id),
  );

/** The online screen was seen less than a minute ago: "last activity" would only be noise. */
export const seenJustNow = (s: Screen, nowIso: string): boolean =>
  s.status === 'online' &&
  s.lastSeenAt !== null &&
  new Date(nowIso).getTime() - new Date(s.lastSeenAt).getTime() < 60_000;

export const clientText = (c: Screen['client']): string =>
  c === 'android' ? t('screens.clientAndroid') : c === 'browser' ? t('screens.clientBrowser') : '';

/** Player version, platform and APK version; a dash when nothing is known. */
export function versionText(s: Screen): string {
  const apk = s.appVersion ? `APK ${s.appVersion}` : '';
  const parts = [s.playerVersion, clientText(s.client), apk].filter(Boolean);
  return parts.join(' · ') || t('common.dash');
}

/** Ids of the screens that were online before and are not now (status `offline`). */
export const offlineIds = (items: Screen[]): string[] =>
  items
    .filter((s) => s.paired && s.status === 'offline')
    .map((s) => s.id)
    .sort();
