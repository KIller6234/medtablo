import type { PlayerState } from '@medtablo/shared';
import { useState } from 'react';
import { LONG_ORG_NAME_CHARS } from '../config.js';
import { useI18n } from '../i18n.js';
import { Clock } from './Clock.js';

function Cross() {
  return (
    <svg className="logo" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="19" fill="#fff" />
      <path d="M16 8h8v8h8v8h-8v8h-8v-8H8v-8h8z" fill="var(--cross)" />
    </svg>
  );
}

export function Header({ state, now }: { state: PlayerState; now: () => Date }) {
  const { t, dataLang } = useI18n();
  const [broken, setBroken] = useState(false);
  const { organization: org, floor } = state;
  const where = floor ? t('floorTitle', { n: floor.number }) : t('allFloors');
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
        <h1 className={org.name.length > LONG_ORG_NAME_CHARS ? 'org long' : 'org'} lang={dataLang}>
          {org.name}
        </h1>
        <div className="sub">
          {[
            org.subtitle,
            floor?.name && floor.name !== String(floor.number) ? `${where} · ${floor.name}` : where,
          ]
            .filter(Boolean)
            .join(' · ')}
        </div>
      </div>
      <Clock now={now} />
    </header>
  );
}
