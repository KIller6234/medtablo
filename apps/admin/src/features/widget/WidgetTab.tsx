import { WIDGET_LIMITS } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import {
  createWidgetKey,
  getWidget,
  regenerateWidgetKey,
  revokeWidgetKey,
} from '../../api/widget.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { Feedback, type Result } from './Feedback.js';
import { Generator } from './Generator.js';
import { deeper, Heading, type HeadingLevel } from './Heading.js';
import { KeyCard, type KeyAction } from './KeyCard.js';
import { KeyFields, sitesOf, type KeyDraft } from './KeyFields.js';
import styles from './Widget.module.css';

const EMPTY: KeyDraft = { label: '', branchId: null, sites: '' };

/** "Віджет для сайту" (Д5, ADR 0040); the administrator only, the server enforces it. */
export default function WidgetTab({ headingLevel = 2 }: { headingLevel?: HeadingLevel }) {
  const state = useAsync(getWidget, []);
  const { message, announce } = useAnnouncer();
  const [draft, setDraft] = useState<KeyDraft>(EMPTY);
  const [consent, setConsent] = useState(false);
  const [created, setCreated] = useState<Result>(null);
  const [changed, setChanged] = useState<Result>(null);
  const changedRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; action: KeyAction } | null>(null);
  const id = useId();

  // After the dialog is gone (its opener may be gone too) the focus goes to the outcome.
  useEffect(() => {
    if (changed && !confirm) changedRef.current?.focus();
  }, [changed, confirm]);

  if (state.error && !state.data) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {t('widget.loadError')}: {state.error}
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
        {t('widget.loading')}
      </p>
    );
  }
  const settings = state.data;

  async function run(write: () => Promise<unknown>): Promise<Result> {
    if (busy) return null;
    setBusy(true);
    try {
      await write();
      await state.reload();
      return { ok: true, text: t('widget.saved') };
    } catch (e) {
      return { ok: false, text: e instanceof ApiError ? e.message : t('common.error') };
    } finally {
      setBusy(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!consent) {
      setCreated({ ok: false, text: t('widget.consentNeeded') });
      return;
    }
    setCreated(null);
    const result = await run(() =>
      createWidgetKey({
        label: draft.label,
        branchId: draft.branchId,
        allowedOrigins: sitesOf(draft.sites),
        consent: true,
      }),
    );
    setCreated(result);
    if (result?.ok) {
      setDraft(EMPTY);
      setConsent(false);
    }
  }

  async function apply() {
    if (!confirm) return;
    const { id: keyId, action } = confirm;
    setChanged(null);
    const result = await run(() =>
      action === 'revoke' ? revokeWidgetKey(keyId) : regenerateWidgetKey(keyId),
    );
    setChanged(result);
    setConfirm(null);
  }

  return (
    <>
      <p className={schedule.muted}>{t('widget.intro')}</p>
      <p role="status" className={schedule.status}>
        {message}
      </p>
      {settings.origin === null ? (
        <p className={schedule.alert}>{t('widget.noOrigin')}</p>
      ) : (
        <Generator
          settings={settings}
          origin={settings.origin}
          announce={announce}
          level={headingLevel}
        />
      )}
      <section className={schedule.panel} aria-labelledby={`${id}-keys`}>
        <Heading level={headingLevel} id={`${id}-keys`}>
          {t('widget.keysTitle')}
        </Heading>
        <div ref={changedRef} tabIndex={-1}>
          <Feedback result={changed} />
        </div>
        {settings.keys.length === 0 ? <p className={schedule.muted}>{t('widget.noKeys')}</p> : null}
        {settings.keys.map((item) => (
          <KeyCard
            level={deeper(headingLevel)}
            key={item.id}
            item={item}
            branches={settings.branches}
            run={run}
            onAction={(action) => {
              // An older outcome must not take the focus when this dialog is cancelled.
              setChanged(null);
              setConfirm({ id: item.id, action });
            }}
          />
        ))}
      </section>
      <section className={schedule.panel} aria-labelledby={`${id}-new`}>
        <Heading level={headingLevel} id={`${id}-new`}>
          {t('widget.newTitle')}
        </Heading>
        {settings.keys.length >= WIDGET_LIMITS.keys ? (
          <p className={schedule.muted}>{t('widget.limit')}</p>
        ) : (
          <form className={styles.form} onSubmit={(e) => void create(e)} noValidate>
            <KeyFields draft={draft} onChange={setDraft} branches={settings.branches} />
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              <span>{t('widget.consent')}</span>
            </label>
            <div>
              <button type="submit" className={schedule.primary}>
                {t('widget.create')}
              </button>
            </div>
          </form>
        )}
        <Feedback result={created} />
      </section>
      {confirm ? (
        <ConfirmDialog
          title={t(confirm.action === 'revoke' ? 'widget.revokeTitle' : 'widget.regenerateTitle')}
          text={t(confirm.action === 'revoke' ? 'widget.revokeText' : 'widget.regenerateText')}
          confirmLabel={t(confirm.action === 'revoke' ? 'widget.revoke' : 'widget.regenerate')}
          busy={busy}
          onConfirm={() => void apply()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </>
  );
}
