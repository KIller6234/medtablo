import { useState } from 'react';
import { saveSettings, type TransportSettingsValue } from '../../api/transport.js';
import { t } from '../../i18n/uk.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, useRun } from '../education/parts.js';

const num = (v: string, fallback: number) => (v.trim() === '' ? fallback : Number(v));

export function SettingsSection({
  settings,
  canEdit,
  onChanged,
}: {
  settings: TransportSettingsValue;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [form, setForm] = useState({
    pageSize: String(settings.pageSize),
    soonMin: String(settings.soonMin),
    horizonHours: String(settings.horizonHours),
    groupBy: settings.groupBy,
  });
  const hint = (id: string, a: { 'aria-describedby'?: string }) =>
    [a['aria-describedby'], id].filter(Boolean).join(' ');
  return (
    <Card title={t('transport.settings.title')}>
      <form
        className={styles.form}
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          const body = {
            pageSize: num(form.pageSize, settings.pageSize),
            soonMin: num(form.soonMin, settings.soonMin),
            horizonHours: num(form.horizonHours, settings.horizonHours),
            groupBy: form.groupBy,
          };
          if (await run(() => saveSettings(body))) onChanged();
        }}
      >
        <Field label={t('transport.settings.pageSize')} name="pageSize" error={fieldError}>
          {(id, a) => (
            <input
              id={id}
              {...a}
              type="number"
              min={5}
              max={30}
              value={form.pageSize}
              disabled={!canEdit}
              aria-describedby={hint('transport-page-hint', a)}
              onChange={(e) => setForm({ ...form, pageSize: e.target.value })}
            />
          )}
        </Field>
        <p id="transport-page-hint" className={styles.hint}>
          {t('transport.settings.pageSizeHint')}
        </p>
        <Field label={t('transport.settings.soonMin')} name="soonMin" error={fieldError}>
          {(id, a) => (
            <input
              id={id}
              {...a}
              type="number"
              min={1}
              max={60}
              value={form.soonMin}
              disabled={!canEdit}
              aria-describedby={hint('transport-soon-hint', a)}
              onChange={(e) => setForm({ ...form, soonMin: e.target.value })}
            />
          )}
        </Field>
        <p id="transport-soon-hint" className={styles.hint}>
          {t('transport.settings.soonHint')}
        </p>
        <Field label={t('transport.settings.horizon')} name="horizonHours" error={fieldError}>
          {(id, a) => (
            <input
              id={id}
              {...a}
              type="number"
              min={1}
              max={24}
              value={form.horizonHours}
              disabled={!canEdit}
              aria-describedby={hint('transport-horizon-hint', a)}
              onChange={(e) => setForm({ ...form, horizonHours: e.target.value })}
            />
          )}
        </Field>
        <p id="transport-horizon-hint" className={styles.hint}>
          {t('transport.settings.horizonHint')}
        </p>
        <Field label={t('transport.settings.groupBy')} name="groupBy" error={fieldError}>
          {(id, a) => (
            <select
              id={id}
              {...a}
              value={form.groupBy}
              disabled={!canEdit}
              onChange={(e) =>
                setForm({ ...form, groupBy: e.target.value as TransportSettingsValue['groupBy'] })
              }
            >
              <option value="time">{t('transport.settings.groupTime')}</option>
              <option value="platform">{t('transport.settings.groupPlatform')}</option>
            </select>
          )}
        </Field>
        {canEdit ? (
          <div>
            <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
              {t('transport.settings.save')}
            </button>
          </div>
        ) : null}
      </form>
      <Feedback error={error} message={message} />
    </Card>
  );
}
