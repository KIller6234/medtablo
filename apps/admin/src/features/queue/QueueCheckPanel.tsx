import type { QueueCheckView } from '@medtablo/shared';
import { useId, useState } from 'react';
import { postQueueCheck } from '../../api/queue.js';
import { ApiError } from '../../api/errors.js';
import { t } from '../../i18n/uk.js';
import alerts from '../alerts/Alerts.module.css';
import schedule from '../schedule/Schedule.module.css';

/** «Перевірити зараз»: one request with the saved settings, shows what came (task 7.1). */
export function QueueCheckPanel({
  canEdit,
  unsaved = false,
}: {
  canEdit: boolean;
  unsaved?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<QueueCheckView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  async function run() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setResult(await postQueueCheck());
    } catch (err) {
      setResult(null);
      setError(
        `${t('queue.checkRequestFailed')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`${schedule.panel} ${alerts.statusBox}`} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{t('queue.checkTitle')}</h2>
      <p className={schedule.muted}>{t('queue.checkIntro')}</p>
      {canEdit && unsaved ? (
        <p className={schedule.muted} role="note">
          {t('queue.checkUnsaved')}
        </p>
      ) : null}
      {canEdit ? (
        <div>
          <button
            type="button"
            className={schedule.btn}
            aria-disabled={busy}
            onClick={() => void run()}
          >
            {busy ? t('queue.checking') : t('queue.checkNow')}
          </button>
        </div>
      ) : (
        <p className={schedule.muted} role="note">
          {t('queue.checkReadOnly')}
        </p>
      )}
      <div aria-live="polite">
        {error ? <p className={schedule.error}>{error}</p> : null}
        {result ? (
          <>
            <p className={result.ok ? alerts.stateOk : alerts.stateBad}>
              {result.ok
                ? t('queue.checkOk')
                : `${t('queue.checkFailed')}: ${result.error ? t(`queue.error.${result.error.kind}`) : ''}`}
            </p>
            <dl className={alerts.statusList}>
              <dt>{t('queue.checkDuration')}</dt>
              <dd>{result.durationMs}</dd>
              {result.httpStatus !== undefined ? (
                <>
                  <dt>{t('queue.checkHttp')}</dt>
                  <dd>{result.httpStatus}</dd>
                </>
              ) : null}
              {result.ok ? (
                <>
                  <dt>{t('queue.checkRaw')}</dt>
                  <dd>{result.rawCount}</dd>
                  <dt>{t('queue.checkSkipped')}</dt>
                  <dd>{result.skipped}</dd>
                  <dt>{t('queue.checkFields')}</dt>
                  <dd>
                    {result.fieldsSeen.length ? result.fieldsSeen.join(', ') : t('common.dash')}
                  </dd>
                </>
              ) : null}
            </dl>
            {result.ok ? (
              result.calls.length === 0 ? (
                <p className={schedule.muted}>{t('queue.checkNoCalls')}</p>
              ) : (
                <table>
                  <caption>{t('queue.checkCalls')}</caption>
                  <thead>
                    <tr>
                      <th scope="col">{t('queue.checkTicket')}</th>
                      <th scope="col">{t('queue.checkCabinet')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.calls.map((c, i) => (
                      <tr key={`${i}-${c.ticket}-${c.cabinet}`}>
                        <td>{c.ticket}</td>
                        <td>{c.cabinet}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : null}
          </>
        ) : null}
      </div>
    </section>
  );
}
