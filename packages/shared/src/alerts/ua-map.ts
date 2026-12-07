// The alert map (task 6.3): one pure model for the admin preview and the board, so the two cannot
// disagree. The SVG paths live in `ua-map-data.ts` (generated, simplified); each app draws the
// regions with its own small component. Colours are never the only signal: partial (P) is hatched,
// the selected oblast has a thick outline, and the status is also written as text (aria-label).
import { ALERT_OBLASTS, OBLAST_COUNT, type AlertLevel, type AlertStatusChar } from './level.js';
import { UA_MAP_PATHS, UA_MAP_VIEWBOX } from './ua-map-data.js';

export { UA_MAP_VIEWBOX } from './ua-map-data.js';

/** Index (position in the by-oblast string) -> id in the SVG data. Sevastopol (18) has no outline of its own. */
export const OBLAST_PATH_IDS: readonly (string | null)[] = [
  'crimea',
  'volyn',
  'vinnytsia',
  'dnipropetrovsk',
  'donetsk',
  'zhytomyr',
  'zakarpattia',
  'zaporizhia',
  'ivano-frankivsk',
  'kyiv-city',
  'kyiv',
  'kirovohrad',
  'luhansk',
  'lviv',
  'mykolaiv',
  'odessa',
  'poltava',
  'rivne',
  null,
  'sumy',
  'ternopil',
  'kharkiv',
  'kherson',
  'khmelnytskyi',
  'cherkasy',
  'chernivtsi',
  'chernihiv',
];

/** Same order as `ALERT_OBLASTS`; used for the English page (other languages use the Ukrainian name). */
export const ALERT_OBLASTS_EN = [
  'Crimea',
  'Volyn',
  'Vinnytsia',
  'Dnipropetrovsk',
  'Donetsk',
  'Zhytomyr',
  'Zakarpattia',
  'Zaporizhzhia',
  'Ivano-Frankivsk',
  'Kyiv City',
  'Kyiv',
  'Kirovohrad',
  'Luhansk',
  'Lviv',
  'Mykolaiv',
  'Odesa',
  'Poltava',
  'Rivne',
  'Sevastopol',
  'Sumy',
  'Ternopil',
  'Kharkiv',
  'Kherson',
  'Khmelnytskyi',
  'Cherkasy',
  'Chernivtsi',
  'Chernihiv',
] as const;

/** `U` = unknown (no data). */
export type MapStatus = AlertStatusChar | 'U';

/**
 * Map colours on the white plate. Not colour alone: fills differ in lightness (red dark, grey mid,
 * yellow light), "partial" is hatched, every region has a dark outline (3:1 against all fills), the
 * selected oblast has a thick outline, and the legend/aria-label say the status in words.
 */
export const ALERT_MAP_COLORS = {
  R: '#DC2626',
  Y: '#FACC15',
  /** Base of the hatched "partial" fill; the stripes are `partialStripe`. */
  P: '#FECACA',
  partialStripe: '#B91C1C',
  N: '#94A3B8',
  /** Dots on the grey of "no alert": R solid, P hatched, N dotted, Y solid light (not colour alone). */
  nDot: '#334155',
  U: '#E2E8F0',
  /** Thin outline of every region: >= 3:1 against every fill (WCAG 1.4.11), so borders read even where two fills are close in lightness. */
  stroke: '#0F172A',
  /** White halo under the thick outline of the selected oblast. */
  halo: '#FFFFFF',
  selected: '#0F172A',
  plate: '#FFFFFF',
} as const;

const SEVERITY: Record<MapStatus, number> = { U: -1, N: 0, P: 1, Y: 2, R: 3 };

function statusAt(map: string | null, i: number): MapStatus {
  if (map === null) return 'U';
  const c = map[i];
  return c === 'R' || c === 'Y' || c === 'P' || c === 'N' ? c : 'U';
}

/** Status of the outline `i`; Crimea also carries Sevastopol (the more severe of the two). */
export function oblastMapStatus(map: string | null, i: number): MapStatus {
  const own = statusAt(map, i);
  if (i !== 0) return own;
  const sev = statusAt(map, 18);
  return SEVERITY[sev] > SEVERITY[own] ? sev : own;
}

export interface MapRegion {
  index: number;
  id: string;
  d: string;
  status: MapStatus;
  selected: boolean;
}

export interface MapModel {
  viewBox: string;
  /** False = no fresh data: the picture shows a "no data" overlay. */
  hasData: boolean;
  regions: readonly MapRegion[];
  /** Outline of the selected oblast (drawn last, on top), null when none is selected. */
  selected: { index: number; d: string; status: MapStatus } | null;
}

export interface MapInput {
  /** 27 characters R/Y/P/N, or null when there is no data. */
  map: string | null;
  /** Selected oblast index (the organization's region), null = none. */
  oblast: number | null;
  /** What the board shows now: a running alert colours the selected oblast when the map cannot. */
  level?: AlertLevel;
  source?: 'api' | 'test';
}

export function buildMapModel(i: MapInput): MapModel {
  const oblast =
    i.oblast !== null && Number.isInteger(i.oblast) && i.oblast >= 0 && i.oblast < OBLAST_COUNT
      ? i.oblast
      : null;
  // Sevastopol is drawn on the Crimea outline.
  const sel = oblast === 18 ? 0 : oblast;
  const level = i.level ?? 'none';
  const hasData = i.map !== null;
  // Test mode and a held alert without data are not on the API map: the level decides for the selected oblast.
  const forced: MapStatus | null =
    sel !== null && level !== 'none' && (i.source === 'test' || !hasData)
      ? level === 'red'
        ? 'R'
        : 'Y'
      : null;
  const regions: MapRegion[] = [];
  OBLAST_PATH_IDS.forEach((id, index) => {
    if (id === null) return;
    const d = UA_MAP_PATHS[id];
    if (d === undefined) return;
    const selected = index === sel;
    regions.push({
      index,
      id,
      d,
      status: selected && forced ? forced : oblastMapStatus(i.map, index),
      selected,
    });
  });
  const s = regions.find((r) => r.selected);
  return {
    viewBox: UA_MAP_VIEWBOX,
    hasData,
    regions,
    selected: s ? { index: s.index, d: s.d, status: s.status } : null,
  };
}

/** Name of the oblast for a page language: English for `en`, the Ukrainian name otherwise. */
export function oblastName(index: number, lang: string): string {
  const list: readonly string[] = lang === 'en' ? ALERT_OBLASTS_EN : ALERT_OBLASTS;
  return list[index] ?? '';
}
