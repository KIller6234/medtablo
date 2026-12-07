import { LOGO_LIMITS, LOGO_MIME_TYPES, type LogoInfo } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { deleteLogo, getLogo, uploadLogo } from '../../api/logo.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Appearance.module.css';

interface Chosen {
  file: File;
  /** `data:` URL (the admin CSP allows `data:` images, not `blob:`). */
  preview: string;
}

const readAsDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/**
 * Logo of the board header (task A.1). Admin chooses a file, sees a preview, and only then uploads;
 * the browser checks type and size for a quick answer, the server re-checks the bytes themselves.
 */
export function LogoPanel({ canEdit }: { canEdit: boolean }) {
  const state = useAsync((signal) => getLogo(signal), []);
  const { message, announce } = useAnnouncer();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // After an upload or a removal the button that was pressed is gone: the file chooser takes over.
  const focusInput = useRef(false);
  useEffect(() => {
    if (!focusInput.current || confirming || chosen) return;
    focusInput.current = false;
    inputRef.current?.focus();
  });
  const headingId = useId();
  const inputId = useId();
  const logo: LogoInfo['logo'] = state.data?.logo ?? null;

  // A plain function (not a component): a component defined here would remount its children on every render.
  const panel = (children: ReactNode) => (
    <section className={`${schedule.panel} ${styles.org}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('logo.title')}</h2>
      {children}
    </section>
  );

  if (state.error && !state.data) {
    return panel(
      <div role="alert" className={schedule.alert}>
        <p>
          {t('logo.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={() => void state.reload()}>
          {t('appearance.retry')}
        </button>
      </div>,
    );
  }
  if (!state.data) {
    return panel(
      <p role="status" className={schedule.muted}>
        {t('logo.loading')}
      </p>,
    );
  }

  async function onPick(file: File | undefined) {
    setError(null);
    setFileError(null);
    setChosen(null);
    if (!file) return;
    // An empty type (some systems) is not a refusal: the server decides from the bytes.
    if (file.type !== '' && !(LOGO_MIME_TYPES as readonly string[]).includes(file.type)) {
      setFileError(t('logo.badType'));
      return;
    }
    if (file.size > LOGO_LIMITS.maxBytes) {
      setFileError(t('logo.tooLarge'));
      return;
    }
    try {
      setChosen({ file, preview: await readAsDataUrl(file) });
    } catch {
      setFileError(t('common.error'));
    }
  }

  function drop() {
    setChosen(null);
    setFileError(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = '';
  }

  async function submit() {
    if (!chosen || busy) return;
    setBusy(true);
    setError(null);
    try {
      state.setData(await uploadLogo(chosen.file));
      focusInput.current = true;
      drop();
      announce(t('logo.uploaded'));
    } catch (err) {
      setError(
        `${t('logo.uploadError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      state.setData(await deleteLogo());
      focusInput.current = true;
      announce(t('logo.removed'));
    } catch (err) {
      setError(
        `${t('logo.removeError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return panel(
    <>
      <p className={schedule.muted}>{t('logo.intro')}</p>
      <div className={styles.logoRow}>
        {logo ? (
          <>
            <img
              className={styles.logoImg}
              src={logo.url}
              alt={t('logo.currentAlt')}
              width={logo.width}
              height={logo.height}
            />
            <p className={schedule.muted}>
              {t('logo.details')}: {logo.width}×{logo.height}
            </p>
          </>
        ) : (
          <p className={schedule.muted}>{t('logo.none')}</p>
        )}
      </div>
      {canEdit ? (
        <>
          <div className={schedule.field}>
            <label htmlFor={inputId}>{t('logo.chooseLabel')}</label>
            <input
              id={inputId}
              ref={inputRef}
              type="file"
              accept={LOGO_MIME_TYPES.join(',')}
              aria-describedby={fileError ? `${inputId}-err` : undefined}
              aria-invalid={fileError ? 'true' : undefined}
              onChange={(e) => void onPick(e.target.files?.[0])}
            />
          </div>
          {chosen ? (
            <div className={styles.logoRow}>
              <img className={styles.logoImg} src={chosen.preview} alt={t('logo.previewAlt')} />
              <p className={schedule.muted}>{t('logo.previewNote')}</p>
            </div>
          ) : null}
          <div className={styles.actions}>
            {chosen ? (
              <>
                <button
                  type="button"
                  className={schedule.primary}
                  aria-disabled={busy}
                  onClick={() => void submit()}
                >
                  {busy ? t('logo.uploading') : t('logo.upload')}
                </button>
                <button type="button" className={schedule.btn} onClick={drop}>
                  {t('logo.cancel')}
                </button>
              </>
            ) : null}
            {logo && !chosen ? (
              <button
                type="button"
                className={`${schedule.btn} ${schedule.danger}`}
                onClick={() => setConfirming(true)}
              >
                {t('logo.remove')}
              </button>
            ) : null}
          </div>
        </>
      ) : (
        <p className={schedule.muted} role="note">
          {t('logo.readOnly')}
        </p>
      )}
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {fileError ? (
        <p id={`${inputId}-err`} role="alert" className={schedule.error}>
          {fileError}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
      {confirming ? (
        <ConfirmDialog
          title={t('logo.confirmTitle')}
          text={t('logo.confirmText')}
          confirmLabel={t('logo.confirmYes')}
          busy={busy}
          onConfirm={() => void remove()}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
    </>,
  );
}
