import { useCallback, useEffect, useState } from 'react';
import type { Role } from '@medtablo/shared';
import { useAuth } from '../../app/AuthProvider.js';
import { ApiError } from '../../api/errors.js';
import { getOverview, type EduOverview } from '../../api/education.js';
import { t } from '../../i18n/uk.js';
import { BellsSection } from './BellsSection.js';
import styles from './Education.module.css';
import { FieldsSection } from './FieldsSection.js';
import { GroupsSection } from './GroupsSection.js';
import { HolidaysSection } from './HolidaysSection.js';
import { LessonsSection } from './LessonsSection.js';
import { ScreensMoved } from '../screens/ScreensMoved.js';
import { SettingsSection } from './SettingsSection.js';
import { SubstitutionsSection } from './SubstitutionsSection.js';

const SECTIONS = [
  'groups',
  'bells',
  'lessons',
  'substitutions',
  'holidays',
  'screens',
  'settings',
  'fields',
] as const;
type Section = (typeof SECTIONS)[number];

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them (ADR 0051). */
export default function EducationTab() {
  const { user } = useAuth();
  return user ? <EducationPanel role={user.role} /> : null;
}

export function EducationPanel({ role }: { role: Role }) {
  const [data, setData] = useState<EduOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>('groups');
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
            ? t('education.denied')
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
      <p role="alert" className={styles.error}>
        {error}
      </p>
    );
  }
  if (!data) return <p role="status">{t('education.loading')}</p>;

  return (
    <div className={styles.panel}>
      {!canEdit ? <p className={styles.hint}>{t('education.readOnly')}</p> : null}
      <nav aria-label={t('education.sections.label')}>
        <ul className={styles.tabs}>
          {SECTIONS.filter((s) => s !== 'fields' || isAdmin).map((s) => (
            <li key={s}>
              <button
                type="button"
                className={styles.tabBtn}
                aria-current={s === section ? 'true' : undefined}
                onClick={() => setSection(s)}
              >
                {t(`education.sections.${s}`)}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      {section === 'groups' ? (
        <GroupsSection groups={data.groups} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'bells' ? (
        <BellsSection bells={data.bells} canEdit={canEdit} onChanged={load} />
      ) : null}
      {section === 'lessons' ? (
        <LessonsSection
          groups={data.groups}
          customFields={data.customFields}
          mode={data.settings.mode}
          corpusName={data.corpusName}
          canEdit={canEdit}
          onChanged={load}
        />
      ) : null}
      {section === 'substitutions' ? (
        <SubstitutionsSection groups={data.groups} canEdit={canEdit} mode={data.settings.mode} />
      ) : null}
      {section === 'holidays' ? <HolidaysSection canEdit={canEdit} /> : null}
      {section === 'screens' ? <ScreensMoved /> : null}
      {section === 'settings' ? (
        <SettingsSection
          swapParity={data.settings.swapParity}
          mode={data.settings.mode}
          multiBell={data.multiBellLessons}
          canEdit={canEdit}
          isAdmin={isAdmin}
          onChanged={load}
        />
      ) : null}
      {section === 'fields' ? (
        <FieldsSection fields={data.customFields} canEdit={isAdmin} onChanged={load} />
      ) : null}
    </div>
  );
}
