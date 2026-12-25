import { useState } from 'react';
import { saveSettings as save } from '../../api/education.js';
import { ApiError } from '../../api/errors.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { Card, Feedback, Field, useRun } from './parts.js';
import styles from './Education.module.css';

type Mode = 'school' | 'higher';

/** The client replaces the text of every 403; this one needs its own words (the settings are of the whole clinic). */
const saveSettings = (body: Parameters<typeof save>[0]) =>
  save(body).catch((e: unknown) => {
    if (e instanceof ApiError && e.code === 'branch_forbidden') {
      throw new ApiError(e.status, e.code, t('education.settings.wholeClinic'));
    }
    throw e;
  });

export function SettingsSection({
  swapParity,
  mode,
  multiBell = 0,
  canEdit,
  isAdmin,
  onChanged,
}: {
  swapParity: boolean;
  mode: Mode;
  /** Pairs that take several bells (the question of a switch back to a school names them). */
  multiBell?: number;
  canEdit: boolean;
  /** Only an administrator changes the kind of institution (the server checks it too). */
  isAdmin: boolean;
  onChanged: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [swap, setSwap] = useState(swapParity);
  const [next, setNext] = useState<Mode>(mode);
  const [confirming, setConfirming] = useState(false);
  const label = (m: Mode) =>
    t(m === 'higher' ? 'education.settings.modeHigher' : 'education.settings.modeSchool');
  return (
    <>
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
                if (await run(() => saveSettings({ swapParity: swap }))) onChanged();
              }}
            >
              {t('education.settings.save')}
            </button>
          </div>
        ) : null}
      </Card>
      <Card title={t('education.settings.modeTitle')}>
        <Field label={t('education.settings.modeLabel')}>
          {(id, a) => (
            <select
              id={id}
              {...a}
              value={next}
              aria-disabled={!isAdmin || undefined}
              aria-describedby="edu-mode-hint"
              onChange={(e) => {
                if (isAdmin) setNext(e.target.value as Mode);
              }}
            >
              <option value="school">{t('education.settings.modeSchool')}</option>
              <option value="higher">{t('education.settings.modeHigher')}</option>
            </select>
          )}
        </Field>
        <p id="edu-mode-hint" className={styles.hint}>
          {t('education.settings.modeHint')}
          {!isAdmin ? ` ${t('education.settings.modeAdminOnly')}` : ''}
        </p>
        {isAdmin ? (
          <div>
            <button
              className={styles.btn}
              type="button"
              aria-disabled={busy || next === mode || undefined}
              aria-describedby="edu-mode-hint"
              onClick={() => {
                if (next !== mode && !busy) setConfirming(true);
              }}
            >
              {t('education.settings.modeChange')}
            </button>
          </div>
        ) : null}
        <Feedback error={error} message={message} />
        {confirming ? (
          <ConfirmDialog
            title={tf('education.settings.modeConfirmTitle', { mode: label(next) })}
            text={t('education.settings.modeConfirmText')}
            neutral
            {...(next === 'school' && multiBell > 0
              ? { warning: tf('education.settings.modeMultiBell', { n: multiBell }) }
              : {})}
            confirmLabel={t('education.settings.modeConfirm')}
            busy={busy}
            error={error}
            onCancel={() => setConfirming(false)}
            onConfirm={async () => {
              if (
                await run(
                  () => saveSettings({ mode: next, confirmMode: true }),
                  t('education.settings.modeSaved'),
                )
              ) {
                setConfirming(false);
                onChanged();
              }
            }}
          />
        ) : null}
      </Card>
    </>
  );
}
