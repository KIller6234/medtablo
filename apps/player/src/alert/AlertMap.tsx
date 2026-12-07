import {
  ALERT_MAP_COLORS,
  buildMapModel,
  oblastName,
  type MapStatus,
  type PlayerAlert,
} from '@medtablo/shared';
import { useId } from 'react';
import { useI18n } from '../i18n.js';

const STATUS_KEY = {
  R: 'lRed',
  Y: 'lYellow',
  P: 'lPart',
  N: 'lNone',
  U: 'noData',
} as const satisfies Record<MapStatus, string>;

const LEGEND: readonly MapStatus[] = ['R', 'Y', 'P', 'N'];

/** Swatch style per status; "partial" is hatched, so the legend and the map do not rely on colour alone. */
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
 * The alert map of the board (6.3): all oblasts coloured by status, the organization's oblast with
 * a thick outline, "no data" over the picture when the service has none. `role="img"` with a
 * text that names the region and its status (colour is never the only carrier).
 */
export function AlertMap({
  alert,
  legend = true,
}: {
  alert: PlayerAlert;
  /** The legend and the region line under the picture (the side column); off in the small corner map. */
  legend?: boolean;
}) {
  const { t, code } = useI18n();
  const pid = `hatch${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const model = buildMapModel({
    map: alert.map,
    oblast: alert.oblast,
    level: alert.level,
    source: alert.source,
  });
  const sel = model.selected;
  const regionName = alert.oblast === null ? '' : oblastName(alert.oblast, code);
  const regionText =
    sel && regionName ? `${t('region')}: ${regionName} — ${t(STATUS_KEY[sel.status])}` : '';
  const label = [t('mapTitle'), regionText, model.hasData ? '' : t('noData')]
    .filter(Boolean)
    .join('. ');
  return (
    <figure className="amap" data-has-data={model.hasData ? 'true' : 'false'}>
      <div className="amap-pic">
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
          <p className="amap-nodata" aria-hidden="true">
            {t('noData')}
          </p>
        )}
      </div>
      {legend ? (
        <figcaption className="amap-cap">
          {regionText ? <p className="amap-region">{regionText}</p> : null}
          <ul className="amap-legend">
            {LEGEND.map((s) => (
              <li key={s}>
                <span className="amap-sw" style={swatch(s)} aria-hidden="true" />
                {t(STATUS_KEY[s])}
              </li>
            ))}
          </ul>
        </figcaption>
      ) : null}
    </figure>
  );
}
