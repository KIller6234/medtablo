import { useCallback, useEffect, useState } from 'react';
import type { Role } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import {
  createHoliday,
  deleteHoliday,
  getOverview,
  listHolidays,
  saveCustomFields,
  type CultureOverview,
} from '../../api/culture.js';
import { useAuth } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import styles from '../education/Education.module.css';
import { FieldsSection } from '../education/FieldsSection.js';
import { HolidaysSection, type HolidaysApi } from '../education/HolidaysSection.js';
import { EventsSection } from './EventsSection.js';
import { ScreensSection } from './ScreensSection.js';
import { SettingsSection } from './SettingsSection.js';
import { ShowsSection } from './ShowsSection.js';
import { VenuesSection } from './VenuesSection.js';

const SECTIONS = [
  'events',
  'venues',
  'shows',
  'holidays',
  'screens',
  'settings',
  'fields',
] as const;
type Section = (typeof SECTIONS)[number];

const HOLIDAYS: HolidaysApi = { list: listHolidays, create: createHoliday, remove: deleteHoliday };

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them (ADR 0053). */
export default function CultureTab() {
  const { user } = useAuth();
  return user ? <CulturePanel role={user.role} /> : null;
}

export function CulturePanel({ role }: { role: Role }) {
  const [data, setData] = useState<CultureOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('events');
  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((n) => n + 1), []);

  useEffect(() => {
    const ctl = new AbortController();
    getOverview(ctl.signal).then(
      (o) => {
        setData(o);
        setError(null);
      },
      (e: unknown) => {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        setError(
          e instanceof ApiError && e.code === 'product_not_available'
            ? t('culture.denied')
            : e instanceof ApiError
              ? e.message
              : t('common.error'),
        );
      },
    );
    return () => ctl.abort();
  }, [version]);

  const canEdit = role !== 'viewer';
  const isAdmin = role === 'admin' || role === 'owner';
  if (error) {
    return (
      <div role="alert" className={styles.error}>
        <p>{error}</p>
        <button className={styles.ghost} type="button" onClick={load}>
          {t('common.retry')}
        </button>
      </div>
    );
  }
  if (!data) return <p role="status">{t('culture.loading')}</p>;

  return (
    <div className={styles.panel}>
      {!canEdit ? <p className={styles.hint}>{t('culture.readOnly')}</p> : null}
      <nav aria-label={t('culture.nav.label')}>
        <ul className={styles.tabs}>
          {SECTIONS.filter((s) => s !== 'fields' || isAdmin).map((s) => (
            <li key={s}>
              <button
                type="button"
                className={styles.tabBtn}
                aria-current={s === section ? 'true' : undefined}
                onClick={() => {
                  setSection(s);
                  // The new section starts at its heading, so a screen reader hears where it is.
                  queueMicrotask(() =>
                    document.querySelector<HTMLElement>('[data-edu-heading]')?.focus(),
                  );
                }}
              >
                {t(`culture.nav.${s}` as 'culture.nav.events')}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {section === 'events' ? (
        <EventsSection events={data.events} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'venues' ? (
        <VenuesSection venues={data.venues} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'shows' ? (
        <ShowsSection
          events={data.events}
          venues={data.venues}
          customFields={data.customFields}
          canEdit={canEdit}
          onChanged={load}
        />
      ) : null}
      {section === 'holidays' ? <HolidaysSection canEdit={canEdit} api={HOLIDAYS} /> : null}
      {section === 'screens' ? <ScreensSection venues={data.venues} canEdit={canEdit} /> : null}
      {section === 'settings' ? (
        <SettingsSection
          horizonDays={data.settings.horizonDays}
          canEdit={canEdit}
          onChanged={load}
        />
      ) : null}
      {section === 'fields' ? (
        <FieldsSection
          fields={data.customFields}
          canEdit={isAdmin}
          onChanged={load}
          save={saveCustomFields}
          hint={t('culture.fields.hint')}
        />
      ) : null}
    </div>
  );
}
