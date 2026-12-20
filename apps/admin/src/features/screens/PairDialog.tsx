import { useEffect, useId, useRef } from 'react';
import type { Floor, Screen } from '@medtablo/shared';
import { useFocusTrap } from '../../app/hooks/useFocusTrap.js';
import { t } from '../../i18n/uk.js';
import { PairDetailsStep } from './PairDetailsStep.js';
import { usePairFlow } from './usePairFlow.js';
import styles from './PairDialog.module.css';

interface Props {
  /** undefined while loading or after a failed load (see `floorsError`). */
  floors: Floor[] | undefined;
  floorsError: string | null;
  /** `false` for an account limited to branches (КК-6). */
  allFloors: boolean;
  onReloadFloors: () => void;
  onClose: () => void;
  onPaired: (screen: Screen) => void;
}

/** Two steps in one modal: the code shown on the TV, then a name and a floor. Esc closes. */
export function PairDialog({
  floors,
  allFloors,
  floorsError,
  onReloadFloors,
  onClose,
  onPaired,
}: Props) {
  const f = usePairFlow(floors, onPaired);
  const ref = useRef<HTMLDivElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const codeId = useId();
  const reasonId = useId();
  const second = f.step === 'details';

  useFocusTrap(ref, {
    initialFocus: codeRef,
    onEscape: () => {
      if (!f.busy) onClose();
    },
    restoreFocus: false, // the page puts the focus back after the dialog is gone (inert)
  });

  // Each step starts on its first field; a failed code returns to the code field.
  useEffect(() => {
    (second ? nameRef : codeRef).current?.focus();
  }, [second]);
  useEffect(() => {
    if (f.codeError) codeRef.current?.focus();
  }, [f.codeError]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void (second ? f.submitDetails() : f.submitCode());
  };
  const floorsBlock = second && !f.floorsReady;
  const busyText = second ? t('screens.pair.connecting') : t('screens.pair.checking');

  return (
    <div className={styles.overlay}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={styles.dialog}
      >
        <h2 id={titleId} className={styles.title}>
          {t('screens.pair.title')}
        </h2>
        <p className={styles.step}>
          {second ? t('screens.pair.detailsStep') : t('screens.pair.codeStep')}
        </p>
        <p role="status" className="sr-only">
          {f.busy ? busyText : second ? t('screens.pair.statusDetails') : t('screens.pair.status')}
        </p>
        <form onSubmit={submit} className={styles.form} noValidate>
          {second ? (
            <PairDetailsStep
              f={f}
              floors={floors}
              allFloors={allFloors}
              floorsError={floorsError}
              reasonId={reasonId}
              onReloadFloors={onReloadFloors}
              nameRef={nameRef}
            />
          ) : (
            <div className={styles.field}>
              <p className={styles.intro}>{t('screens.pair.intro')}</p>
              <label htmlFor={codeId}>{t('screens.pair.codeLabel')}</label>
              <input
                id={codeId}
                ref={codeRef}
                className={styles.code}
                value={f.codeInput}
                inputMode="numeric"
                autoComplete="off"
                maxLength={12}
                onChange={(e) => f.setCodeInput(e.target.value)}
                aria-invalid={f.codeError ? true : undefined}
                aria-describedby={`${codeId}-hint${f.codeError ? ` ${codeId}-err` : ''}`}
              />
              <p id={`${codeId}-hint`} className={styles.hint}>
                {t('screens.pair.codeHint')}
              </p>
              {f.codeError ? (
                <p id={`${codeId}-err`} role="alert" className={styles.error}>
                  {f.codeError}
                </p>
              ) : null}
            </div>
          )}
          {f.general ? (
            <p role="alert" className={styles.error}>
              {f.general}
            </p>
          ) : null}
          {floorsBlock && !floorsError ? (
            <p id={reasonId} className="sr-only">
              {t('screens.pair.floorsLoading')}
            </p>
          ) : null}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              aria-disabled={f.busy || undefined}
              onClick={() => {
                if (!f.busy) onClose();
              }}
            >
              {t('screens.cancel')}
            </button>
            {second ? (
              <button
                type="button"
                className={styles.secondary}
                aria-disabled={f.busy || undefined}
                onClick={() => {
                  if (!f.busy) f.back();
                }}
              >
                {t('screens.pair.back')}
              </button>
            ) : null}
            <button
              type="submit"
              className={styles.primary}
              aria-disabled={f.busy || floorsBlock || undefined}
              aria-describedby={floorsBlock ? reasonId : undefined}
            >
              {f.busy ? busyText : second ? t('screens.pair.confirm') : t('screens.pair.next')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
