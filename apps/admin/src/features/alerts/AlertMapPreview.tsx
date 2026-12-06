import {
  ALERT_MAP_COLORS,
  ALERT_OBLASTS,
  buildMapModel,
  type AlertStatusView,
  type MapStatus,
} from '@medtablo/shared';
import { useId } from 'react';
import { t } from '../../i18n/uk.js';
import styles from './Alerts.module.css';

const STATUS_LABEL = {
  R: 'alerts.map.R',
  Y: 'alerts.map.Y',
  P: 'alerts.map.P',
  N: 'alerts.map.N',
  U: 'alerts.map.U',
} as const satisfies Record<MapStatus, string>;
const LEGEND: readonly MapStatus[] = ['R', 'Y', 'P', 'N'];

function swatch(s: MapStatus) {
  if (s === 'P')
    return {
      background: `repeating-linear-gradient(45deg, ${ALERT_MAP_COLORS.partialStripe} 0 25%, ${ALERT_MAP_COLORS.P} 25% 50%)`,
    };
  if (s === 'N')
    return {
      backgroundColor: ALERT_MAP_COLORS.N,
      backgroundImage: `radial-gradient(${ALERT_MAP_COLORS.nDot} 22%, transparent 24%)`,
      backgroundSize: '6px 6px',
    };
  return { background: ALERT_MAP_COLORS[s] };
}

/**
 * What a board in this region sees on its map (task 6.3), from the same model as the board.
 * The status endpoint may be older than the admin (no `map`): then the picture says "no data".
 */
export function AlertMapPreview({ status }: { status: AlertStatusView }) {
  const pid = `hatch${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const oblast = status.oblast ?? null;
  const model = buildMapModel({
    map: status.map ?? null,
    oblast,
    level: status.level,
    source: status.source,
  });
  const sel = model.selected;
  const region =
    sel && oblast !== null
      ? `${t('alerts.map.region')}: ${ALERT_OBLASTS[oblast]} — ${t(STATUS_LABEL[sel.status])}`
      : t('alerts.map.noRegion');
  const label = [t('alerts.map.title'), region, model.hasData ? '' : t('alerts.map.U')]
    .filter(Boolean)
    .join('. ');
  return (
    <figure className={styles.map} data-has-data={model.hasData ? 'true' : 'false'}>
      <div className={styles.mapPic}>
        <svg viewBox={model.viewBox} role="img" aria-label={label} focusable="false">
          <defs>
            <pattern
              id={pid}
              width="14"
              height="14"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="14" height="14" fill={ALERT_MAP_COLORS.P} />
              <rect width="7" height="14" fill={ALERT_MAP_COLORS.partialStripe} />
            </pattern>
            <pattern id={`${pid}n`} width="12" height="12" patternUnits="userSpaceOnUse">
              <rect width="12" height="12" fill={ALERT_MAP_COLORS.N} />
              <circle cx="6" cy="6" r="2" fill={ALERT_MAP_COLORS.nDot} />
            </pattern>
          </defs>
          <g stroke={ALERT_MAP_COLORS.stroke} strokeWidth="1.2" strokeLinejoin="round">
            {model.regions.map((r) => (
              <path
                key={r.id}
                d={r.d}
                data-status={r.status}
                fill={
                  r.status === 'P'
                    ? `url(#${pid})`
                    : r.status === 'N'
                      ? `url(#${pid}n)`
                      : ALERT_MAP_COLORS[r.status]
                }
              />
            ))}
          </g>
          {sel ? (
            <g fill="none" strokeLinejoin="round" data-selected="true">
              <path d={sel.d} stroke={ALERT_MAP_COLORS.halo} strokeWidth="13" />
              <path d={sel.d} stroke={ALERT_MAP_COLORS.selected} strokeWidth="7" />
            </g>
          ) : null}
        </svg>
        {model.hasData ? null : (
          <p className={styles.mapNoData} aria-hidden="true">
            {t('alerts.map.U')}
          </p>
        )}
      </div>
      <figcaption>
        <p className={styles.mapRegion}>{region}</p>
        <ul className={styles.mapLegend}>
          {LEGEND.map((s) => (
            <li key={s}>
              <span className={styles.mapSw} style={swatch(s)} aria-hidden="true" />
              {t(STATUS_LABEL[s])}
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}
