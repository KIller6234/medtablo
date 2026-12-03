import type { PlayerState } from '@medtablo/shared';
import { Fragment, useState } from 'react';
import { LONG_ORG_NAME_CHARS } from '../config.js';
import { useI18n, type LocalField } from '../i18n.js';
import { Clock } from './Clock.js';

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

export function Header({ state, now }: { state: PlayerState; now: () => Date }) {
  const { t, field } = useI18n();
  const [broken, setBroken] = useState(false);
  const { organization: org, floor } = state;
  const where = floor ? t('floorTitle', { n: floor.number }) : t('allFloors');
  const name = field(org.tr, 'name', org.name);
  const subtitle = field(org.tr, 'subtitle', org.subtitle);
  const floorName = floor ? field(floor.tr, 'name', floor.name) : null;
  const showFloorName = floorName && floorName.text && floorName.text !== String(floor?.number);
  // Each fragment carries its own language (a Ukrainian fallback inside English text stays uk).
  const parts = [
    subtitle.text ? frag(subtitle) : null,
    showFloorName ? (
      <>
        {where} · {frag(floorName)}
      </>
    ) : (
      where
    ),
  ].filter(Boolean);
  return (
    <header className="bh">
      {org.logoUrl && !broken ? (
        <img
          className="logo"
          src={org.logoUrl}
          alt={t('logoAlt')}
          onError={() => setBroken(true)}
        />
      ) : (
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
