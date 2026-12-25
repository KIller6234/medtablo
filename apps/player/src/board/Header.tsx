import { textOn, type PlayerState } from '@medtablo/shared';
import { Fragment, useEffect, useRef, useState } from 'react';
import { LONG_ORG_NAME_CHARS } from '../config.js';
import { useI18n, type LocalField } from '../i18n.js';
import { Clock } from './Clock.js';

/** Pauses before a failed logo is tried again (server down at boot, a 429 on a shared network); then only a new address or `online`. */
const LOGO_RETRY_MS = [30_000, 120_000, 600_000];

function Cross() {
  return (
    <svg className="logo" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="19" fill="#fff" />
      <path d="M16 8h8v8h8v8h-8v8h-8v-8H8v-8h8z" fill="var(--cross)" />
    </svg>
  );
}

/** Plain text in the page language; a span with lang/dir only where the fragment differs. */
const frag = ({ text, attrs }: LocalField) =>
  Object.keys(attrs).length > 0 ? <span {...attrs}>{text}</span> : text;

export function Header({
  state,
  now,
  place,
  subtitleFallback,
}: {
  state: PlayerState;
  now: () => Date;
  /** Replaces the floor line (the education board names its group there, ADR 0051). */
  place?: string;
  /** Shown when the organization has no subtitle of its own (the education board, ADR 0051). */
  subtitleFallback?: string;
}) {
  const { t, field } = useI18n();
  const { organization: org, floor } = state;
  // The address that failed to load (a new address, the network coming back or a pause retries).
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const attempts = useRef({ url: '', n: 0 });
  const broken = failedUrl !== null && failedUrl === org.logoUrl;
  useEffect(() => {
    if (!broken) return;
    const retry = () => setFailedUrl(null);
    window.addEventListener('online', retry);
    const wait = LOGO_RETRY_MS[attempts.current.n - 1];
    const timer = wait === undefined ? undefined : setTimeout(retry, wait);
    return () => {
      window.removeEventListener('online', retry);
      clearTimeout(timer);
    };
  }, [broken]);
  const where = floor ? t('floorTitle', { n: floor.number }) : t('allFloors');
  const name = field(org.tr, 'name', org.name);
  const subtitle = field(org.tr, 'subtitle', org.subtitle);
  const floorName = floor ? field(floor.tr, 'name', floor.name) : null;
  const showFloorName = floorName && floorName.text && floorName.text !== String(floor?.number);
  // Each fragment carries its own language (a Ukrainian fallback inside English text stays uk).
  const parts = [
    // A sector board names its own kind of timetable: the subtitle of the clinic ("Розклад прийому лікарів") is medical.
    subtitleFallback !== undefined ? subtitleFallback : subtitle.text ? frag(subtitle) : null,
    place !== undefined ? (
      place
    ) : showFloorName ? (
      <>
        {where} · {frag(floorName)}
      </>
    ) : (
      where
    ),
  ].filter(Boolean);
  // The clinic's brand colour paints only this bar; text is black or white, whichever is readable.
  const brand = org.brandColor
    ? { background: org.brandColor, color: textOn(org.brandColor) }
    : undefined;
  return (
    <header className="bh" style={brand}>
      {org.logoUrl && !broken ? (
        <img
          className="logo logo-img"
          src={org.logoUrl}
          alt="" // decorative: the institution name is the heading next to it
          onError={() => {
            const url = org.logoUrl!;
            attempts.current = {
              url,
              n: attempts.current.url === url ? attempts.current.n + 1 : 1,
            };
            setFailedUrl(url);
          }}
        />
      ) : subtitleFallback !== undefined ? null : (
        <Cross />
      )}
      <div className="bh-title">
        <h1 className={name.text.length > LONG_ORG_NAME_CHARS ? 'org long' : 'org'} {...name.attrs}>
          {name.text}
        </h1>
        <div className="sub">
          {parts.map((p, i) => (
            <Fragment key={i}>
              {i > 0 && ' · '}
              {p}
            </Fragment>
          ))}
        </div>
      </div>
      <Clock now={now} />
    </header>
  );
}
