// СА-8: the requests of every client. Addresses: #/support[?filters] and #/support/<id>.
// The owner and the manager read and answer; the server checks both (ADR 0047).
import {
  SUPPORT_LIMITS,
  SUPPORT_STATUSES,
  SUPPORT_TEAM_STATUSES,
  type PlatformTicketDetail,
  type PlatformTicketView,
  type SupportStatus,
} from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import {
  addNote,
  attachmentUrl,
  getTicket,
  listTickets,
  replyToTicket,
  setTicketStatus,
  ticketClients,
} from '../../api/support.js';
import { useHash } from '../../app/router.js';
import { t } from '../../i18n/uk.js';
import { goTo, useFilters } from '../../ui/filters.js';
import { Pager } from '../../ui/Pager.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { errorText, useLoad } from '../clients/hooks.js';
import { Field, focusInvalid, LoadState, TableBox } from '../clients/parts.js';
import { checkFiles, readFiles, sizeText } from './files.js';
import { FilePicker } from './FilePicker.js';
import own from './support.module.css';

const PREFIX = '#/support';
const FILTERS = ['search', 'client', 'status'] as const;
type Values = Record<(typeof FILTERS)[number], string>;

export function SupportPage() {
  const hash = useHash();
  const rest = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : '';
  const [path = ''] = rest.split('?');
  const id = (() => {
    try {
      return decodeURIComponent(path.split('/').filter(Boolean)[0] ?? '');
    } catch {
      return '';
    }
  })();
  return id ? <TicketPage key={id} id={id} /> : <QueuePage />;
}

function StatusBadge({ value }: { value: SupportStatus }) {
  return (
    <span className={`${styles.badge} ${own.status}`} data-ticket={value}>
      {t(`support.statuses.${value}`)}
    </span>
  );
}

function QueuePage() {
  const { query, params } = useFilters(FILTERS);
  const clients = useLoad('support-clients', ticketClients);
  const list = useLoad(params.toString(), (signal) => listTickets(params, signal));
  return (
    <section className={styles.stack}>
      {clients.data ? (
        <FilterForm key={query} initial={params} clients={clients.data.items} />
      ) : (
        <LoadState error={clients.error} retry={clients.reload} />
      )}
      {list.data ? (
        <>
          <p role="status">
            {t('support.newCount').replace('{count}', String(list.data.newCount))}
          </p>
          <Pager section="support" params={params} list={list.data} />
          <Results items={list.data.items} />
        </>
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
    </section>
  );
}

function FilterForm({
  initial,
  clients,
}: {
  initial: URLSearchParams;
  clients: { id: string; name: string }[];
}) {
  const [values, setValues] = useState<Values>(
    () => Object.fromEntries(FILTERS.map((k) => [k, initial.get(k) ?? ''])) as Values,
  );
  const set = (key: keyof Values) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));
  function submit(e: FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams();
    for (const key of FILTERS) if (values[key].trim()) params.set(key, values[key].trim());
    goTo('support', params);
  }
  return (
    <form role="search" className={styles.filters} onSubmit={submit}>
      <label>
        {t('support.search')}
        <input
          type="search"
          maxLength={SUPPORT_LIMITS.search.max}
          value={values.search}
          onChange={set('search')}
        />
      </label>
      <label>
        {t('support.client')}
        <select value={values.client} onChange={set('client')}>
          <option value="">{t('clients.list.any')}</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('support.status')}
        <select value={values.status} onChange={set('status')}>
          <option value="">{t('clients.list.any')}</option>
          {SUPPORT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`support.statuses.${s}`)}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={styles.primary}>
        {t('clients.list.find')}
      </button>
      <a className={styles.ghost} href="#/support">
        {t('clients.list.reset')}
      </a>
    </form>
  );
}

const COLUMNS = ['client', 'subject', 'category', 'status', 'updated', 'messages'] as const;

function Results({ items }: { items: PlatformTicketView[] }) {
  if (items.length === 0) return <p className={styles.empty}>{t('support.empty')}</p>;
  return (
    <TableBox label={t('support.title')} cards>
      <thead>
        <tr>
          {COLUMNS.map((key) => (
            <th key={key} scope="col">
              {t(`support.column.${key}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((r) => (
          <tr key={r.id}>
            <td className={styles.wide}>
              <a
                className={styles.clamp}
                href={`#/clients/${encodeURIComponent(r.client.id)}`}
                title={r.client.name}
              >
                {r.client.name}
              </a>
            </td>
            <th scope="row">
              <a
                href={`${PREFIX}/${encodeURIComponent(r.id)}`}
                aria-label={t('support.openTicket').replace('{subject}', () => r.subject)}
              >
                {r.subject}
              </a>
            </th>
            <td>{t(`support.categories.${r.category}`)}</td>
            <td>
              <StatusBadge value={r.status} />
            </td>
            <td>{formatInstant(r.lastMessageAt)}</td>
            <td>{r.messageCount}</td>
          </tr>
        ))}
      </tbody>
    </TableBox>
  );
}

function TicketPage({ id }: { id: string }) {
  const load = useLoad(`ticket-${id}`, (signal) => getTicket(id, signal));
  const heading = useRef<HTMLHeadingElement>(null);
  const data = load.data;
  useEffect(() => {
    if (data) heading.current?.focus();
  }, [data?.ticket.id]);

  const back = (
    <a className={styles.back} href={PREFIX}>
      {t('support.back')}
    </a>
  );
  if (!data) {
    return (
      <section className={styles.stack}>
        {back}
        <LoadState error={load.error} retry={load.reload} />
      </section>
    );
  }
  return (
    <section className={`${styles.stack} ${own.wide}`}>
      {back}
      <Header data={data} headingRef={heading} onChanged={load.reload} />
      <Messages data={data} />
      <ReplyForm id={id} onDone={load.reload} />
      <Notes data={data} onDone={load.reload} />
    </section>
  );
}

function Header({
  data,
  headingRef,
  onChanged,
}: {
  data: PlatformTicketDetail;
  headingRef: RefObject<HTMLHeadingElement>;
  onChanged: () => void;
}) {
  const { ticket } = data;
  const id = useId();
  const [status, setStatus] = useState<(typeof SUPPORT_TEAM_STATUSES)[number]>(
    ticket.status === 'new' ? 'in_progress' : ticket.status,
  );
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  // After an answer the status of the request changed: the list follows it.
  useEffect(() => {
    if (ticket.status !== 'new') setStatus(ticket.status);
  }, [ticket.status]);

  async function apply(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setNotice('');
    setFailure('');
    try {
      const out = await setTicketStatus(ticket.id, status);
      setNotice(t(out.changed ? 'support.statusChange.done' : 'support.statusChange.same'));
      onChanged();
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2 ref={headingRef} tabIndex={-1} className={own.heading}>
        {ticket.subject}
      </h2>
      <p className={styles.hint}>
        <StatusBadge value={ticket.status} /> {t(`support.categories.${ticket.category}`)}.{' '}
        {t('support.thread.client')}:{' '}
        <a href={`#/clients/${encodeURIComponent(ticket.client.id)}`}>{ticket.client.name}</a>.{' '}
        {t('support.thread.created')
          .replace('{when}', formatInstant(ticket.createdAt))
          .replace('{name}', () => ticket.createdByName)}
      </p>
      <form className={styles.filters} onSubmit={(e) => void apply(e)}>
        <label htmlFor={`${id}-status`}>{t('support.statusChange.label')}</label>
        <select
          id={`${id}-status`}
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          {SUPPORT_TEAM_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`support.statuses.${s}`)}
            </option>
          ))}
        </select>
        <button type="submit" className={styles.button} aria-disabled={busy}>
          {t('support.statusChange.apply')}
        </button>
      </form>
      <p role="status" className={styles.hint}>
        {notice}
      </p>
      {failure ? (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      ) : null}
    </>
  );
}

function Messages({ data }: { data: PlatformTicketDetail }) {
  const hasFiles = data.messages.some((m) => m.attachments.length > 0);
  return (
    <>
      {hasFiles ? (
        <p role="note" className={own.warning}>
          {t('support.thread.openWarning')}
        </p>
      ) : null}
      <ol className={own.messages} aria-label={t('support.thread.messages')}>
        {data.messages.map((m) => (
          <li key={m.id} className={own.message} data-author={m.author}>
            <p className={own.who}>
              {m.author === 'team' ? t('support.thread.fromTeam') : t('support.thread.fromClient')}
              {m.authorName ? `: ${m.authorName}` : ''}, {formatInstant(m.createdAt)}
            </p>
            <p className={own.text}>{m.body}</p>
            {m.attachments.length > 0 ? (
              <ul className={own.files} aria-label={t('support.thread.attachments')}>
                {m.attachments.map((a) => (
                  <li key={a.id} className={own.chip}>
                    <a href={attachmentUrl(a.id)} download>
                      {t('support.thread.download')
                        .replace('{name}', () => a.name)
                        .replace('{size}', sizeText(a.bytes))}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
    </>
  );
}

function ReplyForm({ id, onDone }: { id: string; onDone: () => void }) {
  const field = useId();
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [status, setStatus] = useState<(typeof SUPPORT_TEAM_STATUSES)[number]>('waiting_client');
  const [files, setFiles] = useState<File[]>([]);
  const [problems, setProblems] = useState<{ text?: string; files?: string }>({});
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice('');
    setFailure('');
    const found: typeof problems = {};
    if (text.trim().length === 0 || text.length > SUPPORT_LIMITS.body.max) {
      found.text = t('support.reply.empty');
    }
    const fileProblem = checkFiles(files);
    if (fileProblem) found.files = fileProblem;
    setProblems(found);
    if (found.text || found.files) return focusInvalid(form.current);
    setBusy(true);
    try {
      const out = await replyToTicket(id, {
        body: text,
        status,
        attachments: await readFiles(files),
      });
      setText('');
      setFiles([]);
      setNotice(
        t(
          out.mail === 'sent'
            ? 'support.reply.sentMail'
            : out.mail === 'none'
              ? 'support.reply.sentNoMail'
              : 'support.reply.sentMailFailed',
        ),
      );
      onDone();
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form ref={form} className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
      <h3>{t('support.reply.title')}</h3>
      <Field label={t('support.reply.text')} hint={t('support.reply.hint')} error={problems.text}>
        {(attrs) => (
          <textarea
            {...attrs}
            rows={6}
            maxLength={SUPPORT_LIMITS.body.max}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setProblems((p) => ({ ...p, text: undefined }));
            }}
          />
        )}
      </Field>
      <Field label={t('support.reply.status')}>
        {(attrs) => (
          <select
            {...attrs}
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
          >
            {SUPPORT_TEAM_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`support.statuses.${s}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <FilePicker
        files={files}
        onChange={(next) => {
          setFiles(next);
          setProblems((p) => ({ ...p, files: undefined }));
        }}
        busy={busy}
        error={problems.files}
        errorId={`${field}-files-error`}
        inputRef={input}
      />
      {problems.files ? (
        <span id={`${field}-files-error`} className={styles.error}>
          {problems.files}
        </span>
      ) : null}
      <div className={styles.row}>
        <button type="submit" className={styles.primary} aria-disabled={busy}>
          {busy ? t('support.reply.sending') : t('support.reply.send')}
        </button>
      </div>
      <p role="status" className={styles.hint}>
        {notice}
      </p>
      {failure ? (
        <p role="alert" className={styles.error}>
          {failure}
        </p>
      ) : null}
    </form>
  );
}

function Notes({ data, onDone }: { data: PlatformTicketDetail; onDone: () => void }) {
  const form = useRef<HTMLFormElement>(null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice('');
    if (text.trim().length === 0 || text.length > SUPPORT_LIMITS.note.max) {
      setProblem(t('support.notes.empty2'));
      return focusInvalid(form.current);
    }
    setProblem('');
    setFailure('');
    setBusy(true);
    try {
      await addNote(data.ticket.id, text);
      setText('');
      setNotice(t('support.notes.added'));
      onDone();
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`${styles.panel} ${own.notes}`} aria-labelledby="notes-title">
      <h3 id="notes-title">{t('support.notes.title')}</h3>
      <p className={styles.hint}>{t('support.notes.hint')}</p>
      {data.notes.length === 0 ? (
        <p className={styles.hint}>{t('support.notes.empty')}</p>
      ) : (
        <ul className={own.messages}>
          {data.notes.map((n) => (
            <li key={n.id} className={own.note}>
              <p className={own.who}>
                {n.authorName}, {formatInstant(n.createdAt)}
              </p>
              <p className={own.text}>{n.body}</p>
            </li>
          ))}
        </ul>
      )}
      <form ref={form} className={styles.stack} onSubmit={(e) => void submit(e)} noValidate>
        <Field label={t('support.notes.text')} error={problem || undefined}>
          {(attrs) => (
            <textarea
              {...attrs}
              rows={3}
              maxLength={SUPPORT_LIMITS.note.max}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setProblem('');
              }}
            />
          )}
        </Field>
        <div className={styles.row}>
          <button type="submit" className={styles.button} aria-disabled={busy}>
            {t('support.notes.add')}
          </button>
        </div>
        <p role="status" className={styles.hint}>
          {notice}
        </p>
        {failure ? (
          <p role="alert" className={styles.error}>
            {failure}
          </p>
        ) : null}
      </form>
    </section>
  );
}
