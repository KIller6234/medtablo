import { useEffect, useId, useRef } from 'react';
import type { DoctorImportResult } from '@medtablo/shared';
import { IMPORT_LIMITS } from '@medtablo/shared';
import { useAnnouncer } from '../../../app/hooks/useAnnouncer.js';
import { useFocusTrap } from '../../../app/hooks/useFocusTrap.js';
import { t, tf } from '../../../i18n/uk.js';
import { ConfirmDialog } from '../../../ui/ConfirmDialog.js';
import { ImportPreview } from './ImportPreview.js';
import { IssueList } from './IssueList.js';
import { useImportFlow, type FlowState } from './useImportFlow.js';
import styles from './ImportDialog.module.css';

interface Props {
  file: File;
  onClose: () => void;
  onDone: (r: DoctorImportResult) => void;
  /** Closes the dialog and opens the file picker again (file problems, failures). */
  onPickAnother: () => void;
}

const NAMES_SHOWN = 10;

/** What a screen reader should hear for the current state (one live region, one sentence). */
function liveText(state: FlowState): string {
  if (state.step === 'reading') return t('schedule.import.reading');
  if (state.step !== 'preview') return '';
  if (state.busy === 'commit') return t('schedule.import.submitting');
  if (state.busy === 'check') return t('schedule.import.checking');
  const { add, update, unchanged, remove, errors } = state.preview.summary;
  return tf('schedule.import.previewReady', { add, update, unchanged, remove, errors });
}

/** Text under the disabled "Імпортувати": why it is disabled. */
function blockedReason(state: Extract<FlowState, { step: 'preview' }>): string | null {
  const { errors, limitExceeded } = state.preview.summary;
  if (errors > 0) return tf('schedule.import.fixErrors', { n: errors });
  if (limitExceeded) return t('schedule.import.fixLimit');
  return null;
}

/** Modal flow of the Excel import: read -> preview -> confirm. Esc closes, Tab is trapped. */
export function ImportDialog({ file, onClose, onDone, onPickAnother }: Props) {
  const flow = useImportFlow(file, onDone);
  const { state } = flow;
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const hintId = useId();
  const { message, announce } = useAnnouncer();
  const pending = state.step === 'preview' ? state.pendingDelete : null;
  const busy = state.step === 'preview' ? state.busy : null;

  useFocusTrap(ref, {
    paused: pending !== null, // the confirmation dialog owns the keyboard
    onEscape: () => {
      if (!busy) onClose();
    },
    restoreFocus: false, // the page focuses its own button
  });

  // When the step changes, keep the focus inside the dialog (the old element may be gone).
  useEffect(() => {
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
  }, [state.step]);

  const live = liveText(state);
  useEffect(() => {
    announce(live);
  }, [live, announce]);

  const visibleBusy =
    state.step === 'reading'
      ? t('schedule.import.reading')
      : state.step === 'preview' && busy
        ? busy === 'commit'
          ? t('schedule.import.submitting')
          : t('schedule.import.checking')
        : null;
  const dead =
    state.step === 'fileError' || state.step === 'parseErrors' || state.step === 'failed';
  const reason = state.step === 'preview' ? blockedReason(state) : null;
  const blocked = reason !== null;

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
          {t('schedule.import.title')}
        </h2>
        <p className={styles.file}>{tf('schedule.import.fileName', { name: file.name })}</p>
        <p role="status" className="sr-only">
          {message}
        </p>
        {visibleBusy ? <p className={styles.busy}>{visibleBusy}</p> : null}

        {state.step === 'fileError' ? (
          <p role="alert" className={styles.error}>
            {t(`schedule.import.file.${state.code}`)}
          </p>
        ) : null}

        {state.step === 'failed' ? (
          <p role="alert" className={styles.error}>
            {t('schedule.import.failed')}: {state.message}
          </p>
        ) : null}

        {state.step === 'parseErrors' ? (
          <IssueList
            title={t('schedule.import.errorsTitle')}
            issues={state.errors}
            kind="error"
            note={
              state.truncated
                ? tf('schedule.import.truncated', { n: IMPORT_LIMITS.issues })
                : undefined
            }
          />
        ) : null}

        {state.step === 'preview' ? (
          <ImportPreview
            state={state}
            onToggleDelete={(on) =>
              void (on ? flow.askDeleteMissing() : flow.disableDeleteMissing())
            }
          />
        ) : null}

        <div className={styles.footer}>
          {reason ? (
            <p id={hintId} className={styles.hint}>
              {reason}
            </p>
          ) : null}
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondary}
              onClick={() => {
                if (!busy) onClose();
              }}
              aria-disabled={busy ? true : undefined}
            >
              {state.step === 'preview' ? t('schedule.import.cancel') : t('schedule.import.close')}
            </button>
            {state.step === 'preview' ? (
              <button
                type="button"
                className={styles.primary}
                onClick={() => {
                  if (blocked || busy) return;
                  void flow.submit();
                }}
                aria-disabled={blocked || busy ? true : undefined}
                aria-describedby={reason ? hintId : undefined}
              >
                {busy === 'commit' ? t('schedule.import.submitting') : t('schedule.import.submit')}
              </button>
            ) : null}
            {dead ? (
              <button type="button" className={styles.primary} onClick={onPickAnother}>
                {t('schedule.import.pickAnother')}
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {pending ? (
        <ConfirmDialog
          title={t('schedule.import.deleteConfirmTitle')}
          text={tf('schedule.import.deleteConfirmText', { n: pending.summary.remove })}
          warning={t('schedule.import.deleteConfirmWarning')}
          confirmLabel={t('schedule.import.deleteConfirmYes')}
          onConfirm={flow.confirmDeleteMissing}
          onCancel={flow.cancelDeleteMissing}
        >
          <ul className={styles.names}>
            {pending.removed.slice(0, NAMES_SHOWN).map((d) => (
              <li key={d.id}>{d.name}</li>
            ))}
            {pending.summary.remove > NAMES_SHOWN ? (
              <li>
                {tf('schedule.import.deleteMore', { n: pending.summary.remove - NAMES_SHOWN })}
              </li>
            ) : null}
          </ul>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
