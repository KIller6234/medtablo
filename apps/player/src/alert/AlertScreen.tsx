import { useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react';
import type { PlayerAlert, PlayerState, Translate } from '@medtablo/shared';
import { hhmm } from '../board/OfflineBadge.js';
import { makeI18n, useI18n } from '../i18n.js';
import { PAGE_SECONDS } from '../config.js';
import { pageSlice, paginate } from '../board/paginate.js';
import { usePage } from '../board/usePage.js';
import { AlertMap } from './AlertMap.js';
import type { AlertView } from './view.js';

/** Estimated wrapped lines of `text` when `perLine` characters fit on a line (line breaks kept). */
function estLines(text: string, perLine: number): number {
  return text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
}

/**
 * Font tier of the address from its LINES as well as its characters: the box under the headline
 * has a fixed height (about 17 cqw), so more lines = a smaller font; the headline is never
 * squeezed. Characters per line are for the full width at each size (bold, Cyrillic).
 */
export function shelterSize(text: string): 'l' | 'm' | 's' | 'xs' {
  if (estLines(text, 52) <= 4) return 'l';
  if (estLines(text, 66) <= 5) return 'm';
  if (estLines(text, 84) <= 6) return 's';
  return 'xs';
}

/**
 * The full-screen air-raid warning (6.4) and the 60 s "all clear" that follows it. Texts come from
 * the catalogue (`alarmTitle`, `red`/`yellow`, `go`, `shelter`, `clear`), in the language the
 * rotation shows now, so every enabled language gets its turn. Sits above everything; the schedule is not
 * rendered under it.
 *
 * Shelter: the floor of this screen (Ukrainian base text + per-language translation, Ukrainian
 * where a language has none). A screen for all floors has no single shelter and a floor without an
 * address has none: both show "ask the staff" (`shelterNone`) instead of a made-up address.
 */
export function AlertScreen({
  view,
  alert,
  floor,
  shelters,
}: {
  view: Exclude<AlertView, 'none'>;
  alert: PlayerAlert;
  floor: PlayerState['floor'];
  /** Shelters of every floor: the list of an all-floors screen (R1.7); ignored on a floor screen. */
  shelters?: PlayerState['shelters'];
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const test = alert.source === 'test';
  const mark = test ? (
    <p className="alert-test" data-testid="alert-test">
      {t('testMark')}
    </p>
  ) : null;

  if (view === 'clear') {
    return (
      <section className="alert-screen alert-clear" aria-labelledby="alert-h" data-alert="clear">
        <p className="sr-only" role="status" lang="uk">
          {makeI18n('uk').t('clear')}
        </p>
        {mark}
        <h1 id="alert-h" className="alert-clear-title">
          {t('clear')}
        </h1>
        <p className="alert-clear-sub">{t('clearSub')}</p>
      </section>
    );
  }

  const red = alert.level === 'red';
  const shelter = floor ? i18n.field(floor.tr, 'shelter', floor.shelter ?? '') : null;
  const address = shelter?.text.trim() ?? '';
  const since = alert.since ? Date.parse(alert.since) : Number.NaN;
  // One steady announcement per episode and level, in Ukrainian: the visible text changes language
  // every few seconds and must not be read out again each time.
  const uk = makeI18n('uk').t;
  return (
    <section
      className="alert-screen"
      aria-labelledby="alert-h"
      data-alert={alert.level}
      data-source={alert.source}
    >
      <p
        className="sr-only"
        role="alert"
        lang="uk"
        key={`${alert.source}-${alert.level}-${alert.since}`}
      >
        {test ? `${uk('testMark')}. ` : ''}
        {uk('alarmTitle')} {uk(red ? 'red' : 'yellow')}
      </p>
      {mark}
      <div className="alert-head">
        <h1 id="alert-h" className="alert-title">
          {t('alarmTitle')}
        </h1>
        <p className="alert-level">{t(red ? 'red' : 'yellow')}</p>
        <p className="alert-go">{t('go')}</p>
      </div>
      <div className="alert-corner">
        <AlertMap alert={alert} legend={false} />
      </div>
      {!floor && shelters && shelters.length > 0 ? (
        <ShelterList shelters={shelters} since={Number.isFinite(since) ? since : null} />
      ) : (
        <ShelterBox
          key={`${i18n.code}|${address}|${since}`}
          address={address}
          attrs={shelter?.attrs}
          since={Number.isFinite(since) ? since : null}
        />
      )}
    </section>
  );
}

const TIERS = ['l', 'm', 's', 'xs'] as const;

/** Floor label of the list: ground and basement have their own words, a minus is U+2212. */
function floorLabel(n: number, name: string, t: Translate): string {
  if (n === 0) return name ? `${name}:` : t('floorGround');
  if (n === -1) return name ? `${name}:` : t('floorBasement');
  return t('shelterFloor', { n: n < 0 ? `\u2212${Math.abs(n)}` : String(n) });
}

/**
 * Shelters by floor for a screen of all floors (R1.7): "Floor N: address", an empty address reads
 * "ask the staff". The font never goes below 1.6 cqw (legible from afar); what does not fit goes to
 * the next page. The pages turn like the board's ones, the page counter says "Page p of n", and
 * every floor is on exactly one page: nothing is cut off and nothing is dropped. After a language
 * change the pages are measured again (other texts wrap differently).
 */
function ShelterList({
  shelters,
  since,
}: {
  shelters: NonNullable<PlayerState['shelters']>;
  since: number | null;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [counts, setCounts] = useState<number[] | null>(null);
  const lines = shelters.reduce((n, s) => n + estLines(s.shelter, 40), 0);
  const size = lines <= 4 ? 'l' : lines <= 8 ? 'm' : 's';
  // A new language or new data: show everything once, so it can be measured before paint.
  useLayoutEffect(() => setCounts(null), [i18n.code, shelters, since]);
  useLayoutEffect(() => {
    const el = box.current;
    const ul = list.current;
    if (counts !== null || !el || !ul) return;
    // Everything of the box that is not the list (time line, page counter) and the gaps between.
    const others = [...el.children].filter((c) => c !== ul) as HTMLElement[];
    const flexGap = Number.parseFloat(getComputedStyle(el).rowGap) || 0;
    const extra = others.reduce((n, c) => n + c.offsetHeight + flexGap, 0);
    const available = el.clientHeight - extra;
    if (ul.offsetHeight <= available + 1) {
      setCounts([shelters.length]);
      return;
    }
    const gap = Number.parseFloat(getComputedStyle(ul).rowGap) || 0;
    const heights = [...ul.children].map((li) => (li as HTMLElement).offsetHeight + gap);
    setCounts(paginate(heights, available + gap));
  }, [counts, shelters.length]);
  const fitted = counts ?? [shelters.length];
  const page = usePage(PAGE_SECONDS, fitted);
  const rows = counts === null ? shelters : pageSlice(shelters, fitted, page);
  const pages = fitted.length;
  return (
    <div className="alert-shelterbox alert-shelterbox-list" ref={box}>
      <ul className="alert-shelters" data-size={size} ref={list}>
        {rows.map((s) => {
          const f = i18n.field(s.tr, 'shelter', s.shelter);
          const text = f.text.trim();
          const name = i18n.field(s.tr, 'name', s.name ?? '').text.trim();
          return (
            <li key={s.number}>
              <span className="alert-floor">{floorLabel(s.number, name, t)}</span>{' '}
              <b className="alert-address" {...(text ? f.attrs : {})}>
                {text || t('shelterStaff')}
              </b>
            </li>
          );
        })}
      </ul>
      <p
        className="alert-since alert-pager"
        style={{ visibility: pages > 1 ? 'visible' : 'hidden' }}
        aria-hidden={pages > 1 ? undefined : true}
      >
        {t('page', { p: (page % pages) + 1, n: pages })}
      </p>
      {since !== null ? (
        <p className="alert-since">{t('alarmSince', { time: hhmm(since) })}</p>
      ) : null}
    </div>
  );
}

/**
 * The address area. The tier from `shelterSize` is only an estimate; after layout the real height is
 * measured and, while the content does not fit, the time line goes first, then the font steps down
 * a tier. The label and the first lines of the address are never the part that gets cut.
 */
function ShelterBox({
  address,
  attrs,
  since,
}: {
  address: string;
  attrs: HTMLAttributes<HTMLElement> | undefined;
  since: number | null;
}) {
  const { t } = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({
    tier: address ? TIERS.indexOf(shelterSize(address)) : 0,
    time: true,
  });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return;
    if (fit.time && since !== null) setFit({ ...fit, time: false });
    else if (fit.tier < TIERS.length - 1) setFit({ ...fit, tier: fit.tier + 1 });
  }, [fit, since]);
  return (
    <div className="alert-shelterbox" ref={box}>
      {address ? (
        <p className="alert-shelter" data-size={TIERS[fit.tier]}>
          <span className="alert-shelter-label">{t('shelter')}</span>
          <b className="alert-address" {...attrs}>
            {address}
          </b>
        </p>
      ) : (
        <p className="alert-shelter" data-size="l" data-fallback="true">
          <b className="alert-address">{t('shelterNone')}</b>
        </p>
      )}
      {since !== null && fit.time ? (
        <p className="alert-since">{t('alarmSince', { time: hhmm(since) })}</p>
      ) : null}
    </div>
  );
}

/**
 * What shows if the alert screen itself fails to render (task 8.3): no hooks, no map, no state,
 * only the built-in Ukrainian warning in the level colour, so the staff still gets the message
 * while the page reloads. The shelter address is not repeated here (it needs the language logic).
 */
export function AlertFallback({
  view,
  level,
}: {
  view: Exclude<AlertView, 'none'>;
  level: string;
}) {
  const t = makeI18n('uk').t;
  return view === 'clear' ? (
    <section className="alert-screen alert-clear" data-alert="clear" role="alert" lang="uk">
      <h1 className="alert-clear-title">{t('clear')}</h1>
    </section>
  ) : (
    <section className="alert-screen" data-alert={level} role="alert" lang="uk">
      <div className="alert-fallback">
        <h1>{t('alarmTitle')}</h1>
        <p>{t(level === 'red' ? 'red' : 'yellow')}</p>
        <p>{t('go')}</p>
      </div>
    </section>
  );
}
