import { SUPPORT_CATEGORIES, SUPPORT_LIMITS, type SupportCategory } from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import {
  attachmentUrl,
  createTicket,
  getTicket,
  listTickets,
  sendMessage,
} from '../../api/support.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import { Feedback, type Result } from '../widget/Feedback.js';
import widget from '../widget/Widget.module.css';
import { AttachmentPicker } from './AttachmentPicker.js';
import { checkFiles, readFiles, sizeText } from './files.js';
import styles from './Support.module.css';

const WHEN = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  dateStyle: 'short',
  timeStyle: 'short',
});
const when = (iso: string) => WHEN.format(new Date(iso));

type View = { kind: 'list' } | { kind: 'new' } | { kind: 'ticket'; id: string };
/** Where the focus goes when the list is shown again: the control the person came from. */
type Source = { kind: 'new' } | { kind: 'ticket'; id: string };

/** The window title follows the view, so the screen reader and the history tell where the person is. */
function useViewTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} — ${t('shell.documentTitle')}`;
  }, [title]);
}

function FieldError({ id, text }: { id: string; text: string | undefined }) {
  return text ? (
    <p id={id} className={styles.fieldError}>
      {text}
    </p>
  ) : null;
}

const busyClass = (base: string, busy: boolean) => (busy ? `${base} ${styles.busy}` : base);

const errorText = (err: unknown): string =>
  err instanceof ApiError || err instanceof Error ? err.message : t('common.error');

function Status({ value }: { value: 'new' | 'in_progress' | 'waiting_client' | 'resolved' }) {
  return (
    <span className={styles.status} data-status={value}>
      {t(`support.status.${value}`)}
    </span>
  );
}

/** "Підтримка" (КК-7, ADR 0047): requests to the platform team; administrator and owner only. */
export default function SupportTab() {
  const uid = useId();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [source, setSource] = useState<Source | null>(null);
  const list = useAsync(listTickets, []);
  const heading = useRef<HTMLHeadingElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const ticketButtonId = (id: string) => `${uid}-ticket-${id}`;
  useViewTitle(
    view.kind === 'new'
      ? t('support.form.title')
      : view.kind === 'ticket'
        ? t('support.thread.title')
        : t('tabs.support'),
  );

  const toList = (from: Source) => {
    setSource(from);
    setView({ kind: 'list' });
    if (from.kind === 'ticket') void list.reload();
  };
  // Back on the list: the focus returns to the control the person came from (or the heading).
  useEffect(() => {
    if (view.kind !== 'list' || !source || !list.data) return;
    const target =
      source.kind === 'new'
        ? newButton.current
        : (document.getElementById(ticketButtonId(source.id)) ?? heading.current);
    (target ?? heading.current)?.focus();
    setSource(null);
  });

  if (view.kind === 'new') {
    return (
      <NewTicket
        onCancel={() => toList({ kind: 'new' })}
        onCreated={(id) => {
          void list.reload();
          setView({ kind: 'ticket', id });
        }}
      />
    );
  }
  if (view.kind === 'ticket') {
    return <Thread id={view.id} onBack={() => toList({ kind: 'ticket', id: view.id })} />;
  }

  if (list.error && !list.data) {
    return (
      <div role="alert" className={schedule.alert}>
        <p>
          {t('support.loadError')}: {list.error}
        </p>
        <button type="button" className={schedule.btn} onClick={list.reload}>
          {t('appearance.retry')}
        </button>
      </div>
    );
  }
  if (!list.data) {
    return (
      <p role="status" className={schedule.muted}>
        {t('support.loading')}
      </p>
    );
  }
  const canWrite = list.data.canWrite;
  return (
    <>
      <h2 ref={heading} tabIndex={-1} className={styles.heading}>
        {t('support.listHeading')}
      </h2>
      <p className={schedule.muted}>{t('support.intro')}</p>
      <p className={schedule.muted}>{t('support.kb')}</p>
      {canWrite ? (
        <div className={schedule.toolbar}>
          <button
            ref={newButton}
            type="button"
            className={schedule.primary}
            onClick={() => {
              setView({ kind: 'new' });
            }}
          >
            {t('support.newButton')}
          </button>
        </div>
      ) : (
        <p role="note" className={schedule.muted}>
          {t('support.readOnlySession')}
        </p>
      )}
      {list.data.items.length === 0 ? (
        <p className={schedule.muted}>{t('support.empty')}</p>
      ) : (
        <>
          <ul className={styles.list} aria-label={t('support.listLabel')}>
            {list.data.items.map((item) => (
              <li key={item.id} className={styles.ticket}>
                <button
                  id={ticketButtonId(item.id)}
                  type="button"
                  className={styles.subject}
                  aria-label={tf('support.openTicket', { subject: item.subject })}
                  onClick={() => setView({ kind: 'ticket', id: item.id })}
                >
                  {item.subject}
                </button>
                <Status value={item.status} />
                <p className={styles.meta}>
                  <span>
                    {t('support.columns.category')}: {t(`support.categories.${item.category}`)}
                  </span>
                  <span>
                    {t('support.columns.updated')}: {when(item.lastMessageAt)}
                  </span>
                </p>
              </li>
            ))}
          </ul>
          {list.data.items.length >= SUPPORT_LIMITS.listMax ? (
            <p className={schedule.muted}>
              {tf('support.truncated', { n: SUPPORT_LIMITS.listMax })}
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

interface Problems {
  subject?: string;
  text?: string;
  files?: string;
}

function NewTicket({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const subjectField = useRef<HTMLInputElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const fileField = useRef<HTMLInputElement>(null);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState<SupportCategory>('other');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [problems, setProblems] = useState<Problems>({});
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => heading.current?.focus(), []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found: Problems = {};
    const trimmed = subject.trim();
    if (
      trimmed.length < SUPPORT_LIMITS.subject.min ||
      trimmed.length > SUPPORT_LIMITS.subject.max
    ) {
      found.subject = t('support.form.subjectInvalid');
    }
    if (text.trim().length === 0 || text.length > SUPPORT_LIMITS.body.max) {
      found.text = t('support.form.textInvalid');
    }
    const fileProblem = checkFiles(files);
    if (fileProblem) found.files = fileProblem;
    setProblems(found);
    if (found.subject || found.text || found.files) {
      // The first wrong field gets the focus, its message is bound to it.
      (found.subject ? subjectField : found.text ? textField : fileField).current?.focus();
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const created = await createTicket({
        subject: trimmed,
        category,
        body: text,
        attachments: await readFiles(files),
      });
      onCreated(created.id);
    } catch (err) {
      setResult({ ok: false, text: errorText(err) });
      setBusy(false);
    }
  }

  const describe = (base: string, problem: string | undefined) =>
    problem ? `${base} ${base}-err` : base;
  return (
    <form className={widget.form} onSubmit={(e) => void submit(e)} noValidate>
      <h2 ref={heading} tabIndex={-1} className={styles.heading}>
        {t('support.form.title')}
      </h2>
      <section className={schedule.panel}>
        <div className={widget.field}>
          <label htmlFor={`${id}-subject`}>{t('support.form.subject')}</label>
          <input
            id={`${id}-subject`}
            ref={subjectField}
            value={subject}
            maxLength={SUPPORT_LIMITS.subject.max}
            aria-invalid={problems.subject ? true : undefined}
            aria-describedby={describe(`${id}-subject-hint`, problems.subject)}
            onChange={(e) => {
              setSubject(e.target.value);
              setProblems((p) => ({ ...p, subject: undefined }));
            }}
          />
          <small id={`${id}-subject-hint`} className={schedule.muted}>
            {t('support.form.subjectHint')}
          </small>
          <FieldError id={`${id}-subject-hint-err`} text={problems.subject} />
        </div>
        <div className={widget.field}>
          <label htmlFor={`${id}-category`}>{t('support.form.category')}</label>
          <select
            id={`${id}-category`}
            value={category}
            onChange={(e) => setCategory(e.target.value as SupportCategory)}
          >
            {SUPPORT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`support.categories.${c}`)}
              </option>
            ))}
          </select>
        </div>
        <div className={widget.field}>
          <label htmlFor={`${id}-text`}>{t('support.form.text')}</label>
          <textarea
            id={`${id}-text`}
            ref={textField}
            className={styles.textarea}
            value={text}
            maxLength={SUPPORT_LIMITS.body.max}
            aria-invalid={problems.text ? true : undefined}
            aria-describedby={describe(`${id}-text-hint`, problems.text)}
            onChange={(e) => {
              setText(e.target.value);
              setProblems((p) => ({ ...p, text: undefined }));
            }}
          />
          <small id={`${id}-text-hint`} className={schedule.muted}>
            {t('support.form.textHint')}
          </small>
          <FieldError id={`${id}-text-hint-err`} text={problems.text} />
        </div>
        <AttachmentPicker
          files={files}
          onChange={(next) => {
            setFiles(next);
            setProblems((p) => ({ ...p, files: undefined }));
          }}
          busy={busy}
          error={problems.files}
          errorId={`${id}-files-err`}
          inputRef={fileField}
        />
        <FieldError id={`${id}-files-err`} text={problems.files} />
      </section>
      <div className={schedule.toolbar}>
        <button
          type="submit"
          className={busyClass(schedule.primary ?? '', busy)}
          aria-disabled={busy || undefined}
        >
          {busy ? t('support.form.sending') : t('support.form.send')}
        </button>
        <button
          type="button"
          className={busyClass(schedule.btn ?? '', busy)}
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onCancel();
          }}
        >
          {t('support.form.cancel')}
        </button>
      </div>
      <Feedback result={result} />
    </form>
  );
}

function Thread({ id, onBack }: { id: string; onBack: () => void }) {
  const state = useAsync((signal) => getTicket(id, signal), [id]);
  const heading = useRef<HTMLHeadingElement>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const fileField = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [problems, setProblems] = useState<Problems>({});
  const [result, setResult] = useState<Result>(null);
  const [busy, setBusy] = useState(false);
  const data = state.data;
  useViewTitle(data ? `${data.ticket.subject} — ${t('tabs.support')}` : t('support.thread.title'));
  useEffect(() => {
    if (data) heading.current?.focus();
  }, [data?.ticket.id]);

  const back = (
    <button type="button" className={schedule.btn} onClick={onBack}>
      {t('support.back')}
    </button>
  );
  if (state.error && !data) {
    return (
      <>
        <div role="alert" className={schedule.alert}>
          <p>{state.error}</p>
        </div>
        <div className={schedule.toolbar}>{back}</div>
      </>
    );
  }
  if (!data) {
    return (
      <p role="status" className={schedule.muted}>
        {t('support.loading')}
      </p>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const found: Problems = {};
    if (text.trim().length === 0 || text.length > SUPPORT_LIMITS.body.max) {
      found.text = t('support.form.textInvalid');
    }
    const fileProblem = checkFiles(files);
    if (fileProblem) found.files = fileProblem;
    setProblems(found);
    if (found.text || found.files) {
      (found.text ? textField : fileField).current?.focus();
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      await sendMessage(id, { body: text, attachments: await readFiles(files) });
      setText('');
      setFiles([]);
      await state.reload();
      setResult({ ok: true, text: t('support.thread.sent') });
    } catch (err) {
      setResult({ ok: false, text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  const { ticket, messages } = data;
  return (
    <>
      <div className={schedule.toolbar}>{back}</div>
      <h2 ref={heading} tabIndex={-1} className={styles.heading}>
        {ticket.subject}
      </h2>
      <p className={styles.meta}>
        <Status value={ticket.status} />
        <span>{t(`support.categories.${ticket.category}`)}</span>
        <span>
          {tf('support.thread.created', {
            when: when(ticket.createdAt),
            name: ticket.createdByName,
          })}
        </span>
      </p>
      {ticket.status === 'waiting_client' ? (
        <p role="note" className={schedule.muted}>
          {t('support.thread.waiting')}
        </p>
      ) : null}
      {ticket.status === 'resolved' ? (
        <p role="note" className={schedule.muted}>
          {t('support.thread.resolved')}
        </p>
      ) : null}
      <ol className={styles.messages} aria-label={t('support.thread.messages')}>
        {messages.map((m) => (
          <li key={m.id} className={styles.message} data-author={m.author}>
            <p className={styles.who}>
              {m.author === 'team'
                ? t('support.thread.team')
                : (m.authorName ?? t('support.thread.you'))}
              {', '}
              {when(m.createdAt)}
            </p>
            <p className={styles.text}>{m.body}</p>
            {m.attachments.length > 0 ? (
              <ul className={styles.files} aria-label={t('support.thread.attachments')}>
                {m.attachments.map((a) => (
                  <li key={a.id} className={styles.chip}>
                    <a href={attachmentUrl(a.id)} download>
                      {tf('support.thread.download', { name: a.name, size: sizeText(a.bytes) })}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
      {data.canWrite ? (
        <form className={widget.form} onSubmit={(e) => void submit(e)} noValidate>
          <section className={schedule.panel}>
            <div className={widget.field}>
              <label htmlFor={`${fieldId}-reply`}>{t('support.thread.reply')}</label>
              <textarea
                id={`${fieldId}-reply`}
                ref={textField}
                className={styles.textarea}
                value={text}
                maxLength={SUPPORT_LIMITS.body.max}
                aria-invalid={problems.text ? true : undefined}
                aria-describedby={
                  problems.text
                    ? `${fieldId}-reply-hint ${fieldId}-reply-err`
                    : `${fieldId}-reply-hint`
                }
                onChange={(e) => {
                  setText(e.target.value);
                  setProblems((p) => ({ ...p, text: undefined }));
                }}
              />
              <small id={`${fieldId}-reply-hint`} className={schedule.muted}>
                {t('support.thread.replyHint')}
              </small>
              <FieldError id={`${fieldId}-reply-err`} text={problems.text} />
            </div>
            <AttachmentPicker
              files={files}
              onChange={(next) => {
                setFiles(next);
                setProblems((p) => ({ ...p, files: undefined }));
              }}
              busy={busy}
              error={problems.files}
              errorId={`${fieldId}-files-err`}
              inputRef={fileField}
            />
            <FieldError id={`${fieldId}-files-err`} text={problems.files} />
          </section>
          <div>
            <button
              type="submit"
              className={busyClass(schedule.primary ?? '', busy)}
              aria-disabled={busy || undefined}
            >
              {busy ? t('support.form.sending') : t('support.thread.send')}
            </button>
          </div>
          <Feedback result={result} />
        </form>
      ) : (
        <p role="note" className={schedule.muted}>
          {t('support.readOnlySession')}
        </p>
      )}
    </>
  );
}
