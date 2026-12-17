// The one dialog «Підтвердіть кодом із застосунку» (ADR 0038). It is opened by the request layer when
// a sensitive action answers `step_up_required`; the action that waits is sent again after the code
// is accepted, so the form that started it keeps everything that was typed.
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { onUnauthorized } from '../../api/client.js';
import { ApiError } from '../../api/errors.js';
import { setStepUpPrompter, submitStepUp } from '../../api/stepUp.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';

interface Waiting {
  resolve: () => void;
  reject: (e: unknown) => void;
}

const cancelled = () => new ApiError(403, 'step_up_cancelled', t('stepUp.cancelled'));

export function StepUpProvider({ children }: { children: ReactNode }) {
  const [waiting, setWaiting] = useState<Waiting | null>(null);
  const current = useRef<Waiting | null>(null);

  useEffect(
    () =>
      setStepUpPrompter(
        () =>
          new Promise<void>((resolve, reject) => {
            const next = { resolve, reject };
            current.current = next;
            setWaiting(next);
          }),
      ),
    [],
  );
  // A session that ended while the dialog was open: nothing to confirm any more.
  useEffect(
    () =>
      onUnauthorized(() => {
        current.current?.reject(cancelled());
        current.current = null;
        setWaiting(null);
      }),
    [],
  );

  const finish = useCallback((ok: boolean) => {
    const w = current.current;
    current.current = null;
    setWaiting(null);
    if (ok) w?.resolve();
    else w?.reject(cancelled());
  }, []);

  return (
    <>
      {children}
      {waiting ? <StepUpDialog onDone={() => finish(true)} onCancel={() => finish(false)} /> : null}
    </>
  );
}

function StepUpDialog({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef(document.activeElement);
  const titleId = useId();
  const introId = useId();
  const errorId = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const dialog = ref.current!;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    input.current?.focus();
    const previous = opener.current;
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!/^\d{6}$/.test(code)) {
      setError(t('stepUp.need6'));
      input.current?.focus();
      return;
    }
    setError(null);
    setPending(true);
    try {
      await submitStepUp(code);
      onDone();
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === 'step_up_locked'
          ? t('stepUp.locked')
          : err instanceof ApiError && err.code === 'step_up_invalid'
            ? t('stepUp.invalid')
            : err instanceof ApiError
              ? err.message
              : t('common.error'),
      );
      // A new try: the old code is spent, the field is empty and has the focus again.
      setCode('');
      setPending(false);
      input.current?.focus();
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={introId}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <form onSubmit={(e) => void submit(e)} noValidate className={styles.stack}>
        <h3 id={titleId}>{t('stepUp.title')}</h3>
        <p id={introId}>{t('stepUp.intro')}</p>
        <div className={styles.field}>
          <label htmlFor={`${titleId}-code`}>{t('stepUp.code')}</label>
          <input
            id={`${titleId}-code`}
            ref={input}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={6}
            spellCheck={false}
            required
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
          />
        </div>
        <p id={errorId} role="alert" className={styles.error}>
          {error}
        </p>
        <div className={styles.row}>
          <button type="submit" className={styles.primary} aria-disabled={pending}>
            {pending ? t('stepUp.pending') : t('stepUp.submit')}
          </button>
          <button type="button" className={styles.button} onClick={onCancel}>
            {t('stepUp.cancel')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
