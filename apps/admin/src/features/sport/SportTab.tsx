import { useCallback, useEffect, useState } from 'react';
import type { Role } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import { getOverview, saveCustomFields, type SportOverview } from '../../api/sport.js';
import { useAuth } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import styles from '../education/Education.module.css';
import { FieldsSection } from '../education/FieldsSection.js';
import { HolidaysSection, type HolidaysApi } from '../education/HolidaysSection.js';
import { createHoliday, deleteHoliday, listHolidays } from '../../api/sport.js';
import { ChangesSection } from './ChangesSection.js';
import { ScreensSection } from './ScreensSection.js';
import { SectionsSection } from './SectionsSection.js';
import { SessionsSection } from './SessionsSection.js';
import { SettingsSection } from './SettingsSection.js';
import { VenuesSection } from './VenuesSection.js';

const SECTIONS = [
  'sections',
  'venues',
  'sessions',
  'changes',
  'holidays',
  'screens',
  'settings',
  'fields',
] as const;
type Section = (typeof SECTIONS)[number];

const HOLIDAYS: HolidaysApi = { list: listHolidays, create: createHoliday, remove: deleteHoliday };

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them (ADR 0052). */
export default function SportTab() {
  const { user } = useAuth();
  return user ? <SportPanel role={user.role} /> : null;
}

export function SportPanel({ role }: { role: Role }) {
  const [data, setData] = useState<SportOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('sections');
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
            ? t('sport.denied')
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
  if (!data) return <p role="status">{t('sport.loading')}</p>;

  return (
    <div className={styles.panel}>
      {!canEdit ? <p className={styles.hint}>{t('sport.readOnly')}</p> : null}
      <nav aria-label={t('sport.nav.label')}>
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
                {t(`sport.nav.${s}` as 'sport.nav.sections')}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {section === 'sections' ? (
        <SectionsSection sections={data.sections} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'venues' ? (
        <VenuesSection venues={data.venues} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'sessions' ? (
        <SessionsSection
          sections={data.sections}
          venues={data.venues}
          customFields={data.customFields}
          canEdit={canEdit}
          onChanged={load}
        />
      ) : null}
      {section === 'changes' ? <ChangesSection venues={data.venues} canEdit={canEdit} /> : null}
      {section === 'holidays' ? <HolidaysSection canEdit={canEdit} api={HOLIDAYS} /> : null}
      {section === 'screens' ? <ScreensSection venues={data.venues} canEdit={canEdit} /> : null}
      {section === 'settings' ? (
        <SettingsSection swapParity={data.settings.swapParity} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'fields' ? (
        <FieldsSection
          fields={data.customFields}
          canEdit={isAdmin}
          onChanged={load}
          save={saveCustomFields}
          hint={t('sport.fields.hint')}
        />
      ) : null}
    </div>
  );
}
