import { useState } from 'react';
import { saveSettings } from '../../api/sport.js';
import { t } from '../../i18n/uk.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, useRun } from '../education/parts.js';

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
    <Card title={t('sport.settings.title')}>
      <label>
        <input
          type="checkbox"
          checked={swap}
          disabled={!canEdit}
          aria-describedby="sport-swap-hint"
          onChange={(e) => setSwap(e.target.checked)}
        />{' '}
        {t('sport.settings.swap')}
      </label>
      <p id="sport-swap-hint" className={styles.hint}>
        {t('sport.settings.swapHint')}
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
            {t('sport.settings.save')}
          </button>
        </div>
      ) : null}
      <Feedback error={error} message={message} />
    </Card>
  );
}
