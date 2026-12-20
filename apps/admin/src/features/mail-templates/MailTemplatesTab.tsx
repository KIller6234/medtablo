import {
  MAIL_TEMPLATE_KINDS,
  MAIL_TEMPLATE_LANGS,
  type MailTemplateKind,
  type MailTemplateLang,
  type MailTemplatePreview,
} from '@medtablo/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import {
  getMailTemplates,
  previewMailTemplate,
  resetMailTemplate,
  saveMailTemplate,
} from '../../api/mail-templates.js';
import { ApiError } from '../../api/errors.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf, type MessageKey } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import schedule from '../schedule/Schedule.module.css';
import { Feedback, type Result } from '../widget/Feedback.js';
import widget from '../widget/Widget.module.css';

const KIND_LABEL: Record<MailTemplateKind, MessageKey> = {
  invitation: 'mailTemplates.kinds.invitation',
  password_reset: 'mailTemplates.kinds.password_reset',
  email_verification: 'mailTemplates.kinds.email_verification',
};
const LANG_LABEL: Record<MailTemplateLang, MessageKey> = {
  uk: 'mailTemplates.langs.uk',
  en: 'mailTemplates.langs.en',
};
const PLACEHOLDER_LABEL: Record<string, MessageKey> = {
  orgName: 'mailTemplates.placeholders.orgName',
  userName: 'mailTemplates.placeholders.userName',
  inviterName: 'mailTemplates.placeholders.inviterName',
  roleName: 'mailTemplates.placeholders.roleName',
  link: 'mailTemplates.placeholders.link',
  expiresIn: 'mailTemplates.placeholders.expiresIn',
  supportContact: 'mailTemplates.placeholders.supportContact',
};

/** "Листи" (P2.13, ADR 0044): own texts of the mails the platform sends for the clinic; administrator only. */
export default function MailTemplatesTab() {
  const state = useAsync(getMailTemplates, []);
  const [kind, setKind] = useState<MailTemplateKind>('invitation');
  const [lang, setLang] = useState<MailTemplateLang>('uk');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState<MailTemplatePreview | null>(null);
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<{
    kind: MailTemplateKind;
    lang: MailTemplateLang;
  } | null>(null);
  const id = useId();

  const item = state.data?.items.find((i) => i.kind === kind);
  const entry = item?.langs[lang];
  const savedAt = entry?.custom?.updatedAt ?? null;
  const initial = entry ? (entry.custom ?? entry.default) : null;

  // The form starts from the own text, or from the built-in one; a save or a reset reloads it.
  useEffect(() => {
    if (!initial) return;
    setSubject(initial.subject);
    setBody(initial.body);
    setPreview(null);
    // `Boolean(state.data)`: the first load fills the form; later reloads change it only through savedAt
    // (a save or a reset), so an edit in progress is never overwritten by a refresh.
  }, [kind, lang, savedAt, Boolean(state.data)]);

  if (state.error && !state.data) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {t('mailTemplates.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={state.reload}>
          {t('appearance.retry')}
        </button>
      </div>
    );
  }
  if (!state.data || !item || !entry) {
    return (
      <p role="status" className={schedule.muted}>
        {t('mailTemplates.loading')}
      </p>
    );
  }
  const limits = state.data.limits;
  const dirty = initial !== null && (subject !== initial.subject || body !== initial.body);

  /** A switch with unsaved edits asks first: the edits would be lost. */
  function requestSwitch(next: { kind: MailTemplateKind; lang: MailTemplateLang }) {
    if (dirty) setPendingSwitch(next);
    else {
      setKind(next.kind);
      setLang(next.lang);
    }
  }
  function applySwitch() {
    if (!pendingSwitch) return;
    setKind(pendingSwitch.kind);
    setLang(pendingSwitch.lang);
    setPendingSwitch(null);
  }

  async function run(work: () => Promise<void>, ok: MessageKey): Promise<void> {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      await work();
      await state.reload();
      setResult({ ok: true, text: t(ok) });
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : t('common.error') });
    } finally {
      setBusy(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    await run(() => saveMailTemplate(kind, lang, { subject, body }), 'mailTemplates.saved');
  }

  async function showPreview() {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      setPreview(await previewMailTemplate(kind, lang, { subject, body }));
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : t('common.error') });
    } finally {
      setBusy(false);
    }
  }

  async function reset() {
    await run(() => resetMailTemplate(kind, lang), 'mailTemplates.resetDone');
    setConfirmReset(false);
  }

  return (
    <>
      <p className={schedule.muted}>{t('mailTemplates.intro')}</p>
      <section className={schedule.panel} aria-labelledby={`${id}-edit`}>
        <h2 id={`${id}-edit`}>{t('mailTemplates.editTitle')}</h2>
        <form className={widget.form} onSubmit={(e) => void save(e)} noValidate>
          <div className={widget.row}>
            <div className={widget.field}>
              <label htmlFor={`${id}-kind`}>{t('mailTemplates.kind')}</label>
              <select
                id={`${id}-kind`}
                value={kind}
                onChange={(e) => requestSwitch({ kind: e.target.value as MailTemplateKind, lang })}
              >
                {MAIL_TEMPLATE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(KIND_LABEL[k])}
                  </option>
                ))}
              </select>
            </div>
            <div className={widget.field}>
              <label htmlFor={`${id}-lang`}>{t('mailTemplates.lang')}</label>
              <select
                id={`${id}-lang`}
                value={lang}
                onChange={(e) => requestSwitch({ kind, lang: e.target.value as MailTemplateLang })}
              >
                {MAIL_TEMPLATE_LANGS.map((l) => (
                  <option key={l} value={l}>
                    {t(LANG_LABEL[l])}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className={schedule.muted}>
            {entry.custom ? t('mailTemplates.custom') : t('mailTemplates.builtIn')}
            {lang === 'en' && !entry.custom ? ` ${t('mailTemplates.enFallback')}` : ''}
          </p>
          <div className={widget.field}>
            <label htmlFor={`${id}-subject`}>{t('mailTemplates.subject')}</label>
            <input
              id={`${id}-subject`}
              value={subject}
              maxLength={limits.subject}
              aria-describedby={`${id}-hint`}
              onChange={(e) => {
                setSubject(e.target.value);
                setPreview(null);
              }}
            />
          </div>
          <div className={widget.field}>
            <label htmlFor={`${id}-body`}>{t('mailTemplates.body')}</label>
            <textarea
              id={`${id}-body`}
              rows={12}
              value={body}
              maxLength={limits.body}
              aria-describedby={`${id}-hint`}
              onChange={(e) => {
                setBody(e.target.value);
                setPreview(null);
              }}
            />
            <span className={schedule.muted}>
              {tf('mailTemplates.counter', { n: body.length, max: limits.body })}
            </span>
          </div>
          <p id={`${id}-hint`} className={schedule.muted}>
            {t('mailTemplates.hint')}
          </p>
          <div className={widget.row}>
            <button type="submit" className={schedule.primary} disabled={busy}>
              {t('mailTemplates.save')}
            </button>
            <button
              type="button"
              className={schedule.btn}
              disabled={busy}
              onClick={() => void showPreview()}
            >
              {t('mailTemplates.preview')}
            </button>
            <button
              type="button"
              className={schedule.danger}
              disabled={busy || !entry.custom}
              onClick={() => setConfirmReset(true)}
            >
              {t('mailTemplates.reset')}
            </button>
          </div>
        </form>
        <Feedback result={result} />
        {preview && preview.problems.length > 0 ? (
          <div role="alert" className={schedule.alert}>
            <p>{t('mailTemplates.problems')}</p>
            <ul>
              {preview.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {preview && preview.problems.length === 0 ? (
          <div className={widget.key} role="region" aria-label={t('mailTemplates.previewTitle')}>
            <h3>{t('mailTemplates.previewTitle')}</h3>
            <p className={schedule.muted}>{t('mailTemplates.previewNote')}</p>
            <p>
              <strong>{t('mailTemplates.subject')}:</strong> {preview.subject}
            </p>
            <pre className={widget.code} style={{ whiteSpace: 'pre-wrap' }}>
              {preview.body}
            </pre>
          </div>
        ) : null}
      </section>
      <section className={schedule.panel} aria-labelledby={`${id}-ph`}>
        <h2 id={`${id}-ph`}>{t('mailTemplates.placeholdersTitle')}</h2>
        <p className={schedule.muted}>{t('mailTemplates.placeholdersNote')}</p>
        <ul className={widget.list}>
          {item.placeholders.map((name) => (
            <li key={name}>
              <code>{`{{${name}}}`}</code>
              {' — '}
              {PLACEHOLDER_LABEL[name] ? t(PLACEHOLDER_LABEL[name]) : name}
            </li>
          ))}
        </ul>
      </section>
      {pendingSwitch ? (
        <ConfirmDialog
          title={t('mailTemplates.discardTitle')}
          text={t('mailTemplates.discardText')}
          confirmLabel={t('mailTemplates.discard')}
          onConfirm={applySwitch}
          onCancel={() => setPendingSwitch(null)}
        />
      ) : null}
      {confirmReset ? (
        <ConfirmDialog
          title={t('mailTemplates.resetTitle')}
          text={t('mailTemplates.resetText')}
          confirmLabel={t('mailTemplates.reset')}
          busy={busy}
          onConfirm={() => void reset()}
          onCancel={() => setConfirmReset(false)}
        />
      ) : null}
    </>
  );
}
