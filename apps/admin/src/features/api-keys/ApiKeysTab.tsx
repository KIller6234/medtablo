import { API_KEY_LIMITS, type ApiKeyIssued, type ApiKeyView } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { createApiKey, getApiKeys, regenerateApiKey, revokeApiKey } from '../../api/api-keys.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { Feedback, type Result } from '../widget/Feedback.js';
import { deeper, Heading, type HeadingLevel } from '../widget/Heading.js';
import widget from '../widget/Widget.module.css';

type Action = 'regenerate' | 'revoke';

const WHEN = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  dateStyle: 'short',
  timeStyle: 'short',
});
const when = (iso: string | null) => (iso ? WHEN.format(new Date(iso)) : t('apiKeys.never'));

const curl = (origin: string, key: string) =>
  `curl -H "Authorization: Bearer ${key}" ${origin}/api/public/v1/schedule`;

/** "API-ключ" (P6.7, ADR 0043): a read-only key for the clinic's other systems; administrator only. */
export default function ApiKeysTab({ headingLevel = 2 }: { headingLevel?: HeadingLevel }) {
  const state = useAsync(getApiKeys, []);
  const { message, announce } = useAnnouncer();
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState<ApiKeyIssued | null>(null);
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ item: ApiKeyView; action: Action } | null>(null);
  const issuedRef = useRef<HTMLDivElement>(null);
  const id = useId();

  // The new key is the point of the page: the focus goes to it, so a screen reader reads the warning.
  useEffect(() => {
    if (issued) issuedRef.current?.focus();
  }, [issued]);

  if (state.error && !state.data) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {t('apiKeys.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={state.reload}>
          {t('appearance.retry')}
        </button>
      </div>
    );
  }
  if (!state.data) {
    return (
      <p role="status" className={schedule.muted}>
        {t('apiKeys.loading')}
      </p>
    );
  }
  const settings = state.data;

  async function run(write: () => Promise<ApiKeyIssued | void>): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setResult(null);
    try {
      const fresh = await write();
      setIssued(fresh ?? null);
      await state.reload();
      return true;
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : t('common.error') });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (await run(() => createApiKey({ label }))) setLabel('');
  }

  async function apply() {
    if (!confirm) return;
    const { item, action } = confirm;
    await run(async () => {
      if (action === 'revoke') {
        await revokeApiKey(item.id);
        setResult({ ok: true, text: t('apiKeys.revoked') });
        return;
      }
      return regenerateApiKey(item.id);
    });
    setConfirm(null);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      announce(t('apiKeys.copied'));
    } catch {
      announce(t('apiKeys.copyFailed'));
    }
  }

  return (
    <>
      <p className={schedule.muted}>{t('apiKeys.intro')}</p>
      <p role="status" className={schedule.status}>
        {message}
      </p>
      {issued ? (
        <section
          className={schedule.panel}
          aria-labelledby={`${id}-issued`}
          ref={issuedRef}
          tabIndex={-1}
        >
          <Heading level={headingLevel} id={`${id}-issued`}>
            {t('apiKeys.issuedTitle')}
          </Heading>
          <p className={schedule.alert}>{t('apiKeys.issuedWarning')}</p>
          <div className={widget.field}>
            <label htmlFor={`${id}-key`}>{t('apiKeys.keyField')}</label>
            <input id={`${id}-key`} className={widget.code} readOnly value={issued.key} />
          </div>
          {settings.origin ? (
            <div className={widget.field}>
              <label htmlFor={`${id}-curl`}>{t('apiKeys.curlField')}</label>
              <textarea
                id={`${id}-curl`}
                className={widget.code}
                rows={3}
                readOnly
                value={curl(settings.origin, issued.key)}
              />
            </div>
          ) : null}
          <div className={widget.row}>
            <button
              type="button"
              className={schedule.primary}
              onClick={() => void copy(issued.key)}
            >
              {t('apiKeys.copy')}
            </button>
            <button type="button" className={schedule.btn} onClick={() => setIssued(null)}>
              {t('apiKeys.hide')}
            </button>
          </div>
        </section>
      ) : null}
      <section className={schedule.panel} aria-labelledby={`${id}-keys`}>
        <Heading level={headingLevel} id={`${id}-keys`}>
          {t('apiKeys.keysTitle')}
        </Heading>
        {settings.keys.length === 0 ? (
          <p className={schedule.muted}>{t('apiKeys.noKeys')}</p>
        ) : null}
        <ul className={widget.list}>
          {settings.keys.map((item) => (
            <li key={item.id} className={widget.key}>
              <Heading level={deeper(headingLevel)}>{item.label || t('apiKeys.key')}</Heading>
              <p>
                <code>{item.prefix}…</code>
              </p>
              <p className={schedule.muted}>
                {tf('apiKeys.created', { date: when(item.createdAt) })}
                {'. '}
                {tf('apiKeys.lastUsed', { date: when(item.lastUsedAt) })}
              </p>
              <div className={widget.row}>
                <button
                  type="button"
                  className={schedule.btn}
                  onClick={() => setConfirm({ item, action: 'regenerate' })}
                >
                  {t('apiKeys.regenerate')}
                </button>
                <button
                  type="button"
                  className={schedule.danger}
                  onClick={() => setConfirm({ item, action: 'revoke' })}
                >
                  {t('apiKeys.revoke')}
                </button>
              </div>
            </li>
          ))}
        </ul>
        <Feedback result={result} />
      </section>
      <section className={schedule.panel} aria-labelledby={`${id}-new`}>
        <Heading level={headingLevel} id={`${id}-new`}>
          {t('apiKeys.newTitle')}
        </Heading>
        {settings.keys.length >= API_KEY_LIMITS.keys ? (
          <p className={schedule.muted}>{tf('apiKeys.limit', { n: API_KEY_LIMITS.keys })}</p>
        ) : (
          <form className={widget.form} onSubmit={(e) => void create(e)} noValidate>
            <div className={widget.field}>
              <label htmlFor={`${id}-label`}>{t('apiKeys.label')}</label>
              <input
                id={`${id}-label`}
                value={label}
                maxLength={API_KEY_LIMITS.label}
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div>
              <button type="submit" className={schedule.primary} disabled={busy}>
                {t('apiKeys.create')}
              </button>
            </div>
          </form>
        )}
      </section>
      {confirm ? (
        <ConfirmDialog
          title={t(confirm.action === 'revoke' ? 'apiKeys.revokeTitle' : 'apiKeys.regenerateTitle')}
          text={t(confirm.action === 'revoke' ? 'apiKeys.revokeText' : 'apiKeys.regenerateText')}
          confirmLabel={t(confirm.action === 'revoke' ? 'apiKeys.revoke' : 'apiKeys.regenerate')}
          busy={busy}
          onConfirm={() => void apply()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </>
  );
}
