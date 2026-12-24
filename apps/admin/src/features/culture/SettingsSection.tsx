import { useState } from 'react';
import { saveSettings } from '../../api/culture.js';
import { t } from '../../i18n/uk.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, useRun } from '../education/parts.js';

export function SettingsSection({
  horizonDays,
  canEdit,
  onChanged,
}: {
  horizonDays: number;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [days, setDays] = useState(String(horizonDays));
  return (
    <Card title={t('culture.settings.title')}>
      <Field label={t('culture.settings.horizon')} name="horizonDays" error={fieldError}>
        {(id, a) => (
          <select
            id={id}
            {...a}
            value={days}
            disabled={!canEdit}
            aria-describedby={[a['aria-describedby'], 'culture-horizon-hint']
              .filter(Boolean)
              .join(' ')}
            onChange={(e) => setDays(e.target.value)}
          >
            {[1, 2, 3, 4, 5, 6, 7].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
      </Field>
      <p id="culture-horizon-hint" className={styles.hint}>
        {t('culture.settings.horizonHint')}
      </p>
      {canEdit ? (
        <div>
          <button
            className={styles.btn}
            type="button"
            aria-disabled={busy || undefined}
            onClick={async () => {
              if (await run(() => saveSettings(Number(days)))) onChanged();
            }}
          >
            {t('culture.settings.save')}
          </button>
        </div>
      ) : null}
      <Feedback error={error} message={message} />
    </Card>
  );
}
