import { useEffect, useRef, useState } from 'react';
import { resendEmailVerification } from '../../api/emailVerification.js';
import { EMAIL_NOT_VERIFIED_EVENT } from '../../api/emailVerificationEvent.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import styles from '../recovery/Recovery.module.css';

function messageFor(e: unknown): string {
  if (!(e instanceof ApiError)) return t('emailVerification.failed');
  if (e.status === 0) return t('common.network');
  if (e.code === 'mail_daily_limit') return t('emailVerification.dailyLimit');
  if (e.status === 429) return t('emailVerification.tooSoon');
  if (e.code === 'mail_failed') return t('emailVerification.mailFailed');
  if (e.code === 'no_email') return t('emailVerification.noEmail');
  return t('emailVerification.failed');
}

/**
 * Shown when any call is refused with 403 `email_not_verified` (the server runs with
 * REQUIRE_VERIFIED_EMAIL). Mount it once inside the signed-in shell (ADR 0028).
 */
export function EmailNotVerifiedNotice() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(EMAIL_NOT_VERIFIED_EVENT, show);
    return () => window.removeEventListener(EMAIL_NOT_VERIFIED_EVENT, show);
  }, []);
  useEffect(() => {
    if (open) title.current?.focus();
  }, [open]);

  if (!open) return null;

  async function resend() {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      await resendEmailVerification();
      setResult({ ok: true, text: t('emailVerification.sent') });
    } catch (e) {
      setResult({ ok: false, text: messageFor(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section role="alert" aria-labelledby="email-notice-title" className={styles.ok}>
      <h2 id="email-notice-title" ref={title} tabIndex={-1}>
        {t('emailVerification.title')}
      </h2>
      <p>{t('emailVerification.text')}</p>
      <button
        type="button"
        className={styles.link}
        aria-disabled={busy || undefined}
        onClick={() => void resend()}
      >
        {busy ? t('emailVerification.sending') : t('emailVerification.resend')}
      </button>
      {result ? <p role={result.ok ? 'status' : 'alert'}>{result.text}</p> : null}
    </section>
  );
}
