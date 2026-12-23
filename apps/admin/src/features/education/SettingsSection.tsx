import { useState } from 'react';
import { saveSettings } from '../../api/education.js';
import { t } from '../../i18n/uk.js';
import { Card, Feedback, useRun } from './parts.js';
import styles from './Education.module.css';

export function SettingsSection({
  swapParity,
  canEdit,
  onChanged,
}: {
  swapParity: boolean;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [swap, setSwap] = useState(swapParity);
  return (
    <Card title={t('education.settings.title')}>
      <label>
        <input
          type="checkbox"
          checked={swap}
          disabled={!canEdit}
          aria-describedby="edu-swap-hint"
          onChange={(e) => setSwap(e.target.checked)}
        />{' '}
        {t('education.settings.swap')}
      </label>
      <p id="edu-swap-hint" className={styles.hint}>
        {t('education.settings.swapHint')}
      </p>
      {canEdit ? (
        <div>
          <button
            className={styles.btn}
            type="button"
            aria-disabled={busy || undefined}
            onClick={async () => {
              if (await run(() => saveSettings(swap))) onChanged();
            }}
          >
            {t('education.settings.save')}
          </button>
        </div>
      ) : null}
      <Feedback error={error} message={message} />
    </Card>
  );
}
