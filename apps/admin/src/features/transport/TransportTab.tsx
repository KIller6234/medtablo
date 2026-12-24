import { useCallback, useEffect, useState } from 'react';
import type { Role } from '@medtablo/shared';
import { ApiError } from '../../api/errors.js';
import {
  createHoliday,
  deleteHoliday,
  getOverview,
  listHolidays,
  saveCustomFields,
  type TransportOverview,
} from '../../api/transport.js';
import { useAuth } from '../../app/AuthProvider.js';
import { t } from '../../i18n/uk.js';
import styles from '../education/Education.module.css';
import { FieldsSection } from '../education/FieldsSection.js';
import { HolidaysSection, type HolidaysApi } from '../education/HolidaysSection.js';
import { ChangesSection } from './ChangesSection.js';
import { DeparturesSection } from './DeparturesSection.js';
import { RoutesSection } from './RoutesSection.js';
import { ScreensSection } from './ScreensSection.js';
import { SettingsSection } from './SettingsSection.js';
import { StopsSection } from './StopsSection.js';

const SECTIONS = [
  'routes',
  'stops',
  'departures',
  'changes',
  'holidays',
  'screens',
  'settings',
  'fields',
] as const;
type Section = (typeof SECTIONS)[number];

const HOLIDAYS: HolidaysApi = { list: listHolidays, create: createHoliday, remove: deleteHoliday };

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them (ADR 0054). */
export default function TransportTab() {
  const { user } = useAuth();
  return user ? <TransportPanel role={user.role} /> : null;
}

export function TransportPanel({ role }: { role: Role }) {
  const [data, setData] = useState<TransportOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('routes');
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
            ? t('transport.denied')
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
  if (!data) return <p role="status">{t('transport.loading')}</p>;

  return (
    <div className={styles.panel}>
      {!canEdit ? <p className={styles.hint}>{t('transport.readOnly')}</p> : null}
      <nav aria-label={t('transport.nav.label')}>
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
                {t(`transport.nav.${s}` as 'transport.nav.routes')}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {section === 'routes' ? (
        <RoutesSection routes={data.routes} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'stops' ? (
        <StopsSection stops={data.stops} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'departures' ? (
        <DeparturesSection
          routes={data.routes}
          stops={data.stops}
          customFields={data.customFields}
          canEdit={canEdit}
          onChanged={load}
          onOpenChanges={() => {
            setSection('changes');
            queueMicrotask(() =>
              document.querySelector<HTMLElement>('[data-edu-heading]')?.focus(),
            );
          }}
        />
      ) : null}
      {section === 'changes' ? <ChangesSection canEdit={canEdit} /> : null}
      {section === 'holidays' ? <HolidaysSection canEdit={canEdit} api={HOLIDAYS} /> : null}
      {section === 'screens' ? <ScreensSection stops={data.stops} canEdit={canEdit} /> : null}
      {section === 'settings' ? (
        <SettingsSection settings={data.settings} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'fields' ? (
        <FieldsSection
          fields={data.customFields}
          canEdit={isAdmin}
          onChanged={load}
          save={saveCustomFields}
          hint={t('transport.fields.hint')}
        />
      ) : null}
    </div>
  );
}
