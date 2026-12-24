import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  SHOW_STATUSES,
  showExcelTemplate,
  showExportMatrix,
  type ExportShow,
} from '@medtablo/shared';
import {
  createShow,
  deleteShow,
  importShows,
  listShows,
  updateShow,
  type CultureCustomField,
  type CultureEvent,
  type CultureImportReport,
  type CultureShow,
  type CultureVenue,
} from '../../api/culture.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { downloadMatrix, readMatrixFile } from '../education/excel.js';
import {
  Card,
  Feedback,
  Field,
  type FieldError,
  focusHeading,
  TableWrap,
  useRun,
} from '../education/parts.js';
import culture from './Culture.module.css';
import { Dash, dayName, statusName } from './parts.js';

const todayKyiv = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' });
const timeOf = (s: { startTime: string; endTime: string }) => `${s.startTime}–${s.endTime}`;
type Status = (typeof SHOW_STATUSES)[number];

export function ShowsSection({
  events,
  venues,
  customFields,
  canEdit,
  onChanged,
}: {
  events: CultureEvent[];
  venues: CultureVenue[];
  customFields: CultureCustomField[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [truncated, setTruncated] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [removing, setRemoving] = useState<CultureShow | null>(null);
  const [filter, setFilter] = useState({ eventId: '', venueId: '' });
  const [past, setPast] = useState(false);
  const [shows, setShows] = useState<CultureShow[]>([]);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({
    eventId: '',
    venueId: '',
    date: todayKyiv(),
    startTime: '19:00',
    endTime: '',
    price: '',
    status: 'scheduled' as Status,
    note: '',
  });
  const [extra, setExtra] = useState<Record<string, string>>({});
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    const ctl = new AbortController();
    listShows({ ...filter, ...(past ? {} : { from: todayKyiv() }) }, ctl.signal).then(
      (r) => {
        setShows(r.items);
        setTruncated(r.truncated);
        setLoadFailed(false);
      },
      (e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setLoadFailed(true);
      },
    );
    return () => ctl.abort();
  }, [filter, past, tick]);

  const eventId = form.eventId || events[0]?.id || '';
  const venueId = form.venueId || venues[0]?.id || '';
  const chosen = events.find((e) => e.id === eventId);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const filled = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== ''));
    const done = await run(() =>
      createShow({
        ...form,
        eventId,
        venueId,
        ...(Object.keys(filled).length ? { extra: filled } : {}),
      }),
    );
    if (done) {
      setForm({ ...form, price: '', note: '', endTime: '' });
      setExtra({});
      reload();
      onChanged();
    }
  };
  // A new state is chosen in the select and saved with its own button: a slip of the arrow keys never cancels a
  // show. The result and an error stay in the row they are about.
  const [draft, setDraft] = useState<Record<string, Status>>({});
  const [rowNote, setRowNote] = useState<Record<string, { text: string; error: boolean }>>({});
  const [rowBusy, setRowBusy] = useState(false);
  const saveStatus = async (s: CultureShow) => {
    const status = draft[s.id];
    if (rowBusy || !status || status === s.status) return;
    setRowBusy(true);
    try {
      await updateShow(s.id, { status });
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== s.id)));
      setRowNote((n) => ({
        ...n,
        [s.id]: {
          error: false,
          text: tf('culture.shows.statusChanged', {
            event: s.eventTitle,
            date: dayName(s.date),
            time: s.startTime,
            status: statusName(status),
          }),
        },
      }));
      reload();
      setTimeout(() => document.getElementById(`culture-status-${s.id}`)?.focus(), 0);
    } catch (e) {
      setRowNote((n) => ({
        ...n,
        [s.id]: { error: true, text: e instanceof Error ? e.message : t('common.error') },
      }));
    } finally {
      setRowBusy(false);
    }
  };
  const ready = events.length > 0 && venues.length > 0;
  const filtered = filter.eventId !== '' || filter.venueId !== '' || !past;

  return (
    <>
      <Card title={t('culture.shows.title')}>
        <div className={culture.row2} role="group" aria-label={t('culture.shows.filters')}>
          <Field label={t('culture.shows.event')}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={filter.eventId}
                onChange={(e) => setFilter({ ...filter, eventId: e.target.value })}
              >
                <option value="">{t('culture.shows.allEvents')}</option>
                {events.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('culture.shows.venue')}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={filter.venueId}
                onChange={(e) => setFilter({ ...filter, venueId: e.target.value })}
              >
                <option value="">{t('culture.shows.allVenues')}</option>
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <label>
            <input type="checkbox" checked={past} onChange={(e) => setPast(e.target.checked)} />
            {t('culture.shows.showPast')}
          </label>
        </div>
        {loadFailed ? (
          <div role="alert" className={styles.error}>
            <p>{t('culture.shows.loadFailed')}</p>
            <button className={styles.ghost} type="button" onClick={reload}>
              {t('common.retry')}
            </button>
          </div>
        ) : null}
        {shows.length === 0 && loadFailed ? null : shows.length === 0 ? (
          <EmptyState title={t('culture.shows.empty')} text={t('culture.shows.emptyText')} />
        ) : (
          <TableWrap label={t('culture.shows.table')}>
            <table className={styles.table}>
              <caption className="sr-only">{t('culture.shows.table')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('culture.shows.event')}</th>
                  <th scope="col">{t('culture.shows.venue')}</th>
                  <th scope="col">{t('culture.shows.date')}</th>
                  <th scope="col">{t('culture.shows.time')}</th>
                  <th scope="col">{t('culture.shows.price')}</th>
                  <th scope="col">{t('culture.shows.status')}</th>
                  {canEdit ? (
                    <th scope="col">
                      <span className="sr-only">{t('education.actions')}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {shows.map((s) => (
                  <tr key={s.id}>
                    <td data-label={t('culture.shows.event')}>{s.eventTitle}</td>
                    <td data-label={t('culture.shows.venue')}>{s.venueName}</td>
                    <td data-label={t('culture.shows.date')}>{dayName(s.date)}</td>
                    <td data-label={t('culture.shows.time')}>{timeOf(s)}</td>
                    <td data-label={t('culture.shows.price')}>{s.price || <Dash />}</td>
                    <td data-label={t('culture.shows.status')}>
                      {canEdit ? (
                        <div className={styles.row}>
                          <select
                            id={`culture-status-${s.id}`}
                            value={draft[s.id] ?? s.status}
                            aria-label={tf('culture.shows.statusLabel', {
                              event: s.eventTitle,
                              date: dayName(s.date),
                              time: s.startTime,
                            })}
                            aria-invalid={rowNote[s.id]?.error ? 'true' : undefined}
                            aria-describedby={`culture-status-note-${s.id}`}
                            onChange={(e) =>
                              setDraft({ ...draft, [s.id]: e.target.value as Status })
                            }
                          >
                            {SHOW_STATUSES.map((v) => (
                              <option key={v} value={v}>
                                {statusName(v)}
                              </option>
                            ))}
                          </select>
                          {draft[s.id] && draft[s.id] !== s.status ? (
                            <button
                              className={styles.btn}
                              type="button"
                              aria-disabled={rowBusy || undefined}
                              aria-label={tf('culture.shows.saveStatusLabel', {
                                event: s.eventTitle,
                                date: dayName(s.date),
                                time: s.startTime,
                              })}
                              onClick={() => void saveStatus(s)}
                            >
                              {t('culture.shows.saveStatus')}
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        statusName(s.status)
                      )}
                      <span
                        id={`culture-status-note-${s.id}`}
                        role={rowNote[s.id]?.error ? 'alert' : 'status'}
                        aria-live="polite"
                        className={rowNote[s.id]?.error ? styles.error : styles.hint}
                      >
                        {rowNote[s.id]?.text ?? ''}
                      </span>
                    </td>
                    {canEdit ? (
                      <td data-label={t('education.actions')}>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('culture.shows.removeLabel', {
                            event: s.eventTitle,
                            date: dayName(s.date),
                            time: s.startTime,
                          })}
                          onClick={() => setRemoving(s)}
                        >
                          {t('culture.shows.remove')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {shows.length > 0 ? (
          <p role="status" className={styles.hint}>
            {tf('culture.shows.shown', { n: shows.length })}
          </p>
        ) : null}
        {truncated ? (
          <p role="alert" className={styles.error}>
            {t('culture.shows.truncated')}
          </p>
        ) : null}
        {canEdit && !ready ? <p className={styles.hint}>{t('culture.needVenueAndEvent')}</p> : null}
        {canEdit && ready ? (
          <form className={styles.form} onSubmit={add}>
            <Field label={t('culture.shows.event')} name="eventId" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={eventId}
                  onChange={(e) => setForm({ ...form, eventId: e.target.value })}
                >
                  {events.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('culture.shows.venue')} name="venueId" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={venueId}
                  onChange={(e) => setForm({ ...form, venueId: e.target.value })}
                >
                  {venues.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('culture.shows.date')} name="date" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  type="date"
                  required
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                />
              )}
            </Field>
            <div className={culture.times}>
              <Field label={t('culture.shows.start')} name="startTime" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    required
                    value={form.startTime}
                    onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t('culture.shows.end')} name="endTime" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    value={form.endTime}
                    aria-describedby={[a['aria-describedby'], 'culture-end-hint']
                      .filter(Boolean)
                      .join(' ')}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <p id="culture-end-hint" className={styles.hint}>
              {chosen?.durationMin
                ? tf('culture.shows.endHintDuration', { n: chosen.durationMin })
                : t('culture.shows.endHint')}
            </p>
            <Field label={t('culture.shows.price')} name="price" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.price}
                  maxLength={40}
                  onChange={(e) => setForm({ ...form, price: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('culture.shows.status')} name="status" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as Status })}
                >
                  {SHOW_STATUSES.map((v) => (
                    <option key={v} value={v}>
                      {statusName(v)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('culture.shows.note')} name="note" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  aria-describedby={
                    [a['aria-describedby'], form.status === 'moved' ? 'culture-moved-hint' : '']
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  value={form.note}
                  maxLength={120}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              )}
            </Field>
            {form.status === 'moved' ? (
              <p id="culture-moved-hint" className={styles.hint}>
                {t('culture.shows.movedHint')}
              </p>
            ) : null}
            {customFields.map((f) => (
              <Field key={f.key} label={f.label.uk} name={`extra.${f.key}`} error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    value={extra[f.key] ?? ''}
                    maxLength={f.maxLength ?? 200}
                    onChange={(e) => setExtra({ ...extra, [f.key]: e.target.value })}
                  />
                )}
              </Field>
            ))}
            <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
              {t('culture.shows.add')}
            </button>
          </form>
        ) : null}
        <Feedback error={error} message={message} />
        {removing ? (
          <ConfirmDialog
            title={tf('culture.shows.confirmTitle', { event: removing.eventTitle })}
            text={t('culture.shows.confirmText')}
            confirmLabel={t('culture.shows.remove')}
            busy={busy}
            error={error}
            onCancel={() => setRemoving(null)}
            onConfirm={async () => {
              if (await run(() => deleteShow(removing.id), t('education.deleted'))) {
                setRemoving(null);
                reload();
                onChanged();
                focusHeading();
              }
            }}
          />
        ) : null}
      </Card>
      <ExcelCard
        customFields={customFields}
        canEdit={canEdit}
        shows={shows}
        listFailed={loadFailed}
        incomplete={filtered || truncated}
        onImported={() => {
          reload();
          onChanged();
        }}
      />
    </>
  );
}

function toExport(s: CultureShow): ExportShow {
  return {
    event: s.eventTitle,
    venue: s.venueName,
    date: s.date,
    startTime: s.startTime,
    endTime: s.endTime,
    price: s.price,
    status: s.status,
    note: s.note,
    kind: s.kind,
    age: s.ageLimit,
    durationMin: s.durationMin,
    extra: s.extra,
  };
}

function ExcelCard({
  customFields,
  canEdit,
  shows,
  incomplete,
  listFailed,
  onImported,
}: {
  customFields: CultureCustomField[];
  canEdit: boolean;
  shows: CultureShow[];
  /** The list is filtered, hides the past or is cut: an export of it would be a partial file. */
  incomplete: boolean;
  /** The list did not load: a replace would work blind, so it waits for a retry. */
  listFailed: boolean;
  onImported: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [result, setResult] = useState<CultureImportReport | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);
  const [mode, setMode] = useState<'replace' | 'add'>('replace');
  const [matrix, setMatrix] = useState<unknown[][] | null>(null);
  const [report, setReport] = useState<CultureImportReport | null>(null);
  const [fileError, setFileError] = useState<FieldError | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function onFile(file: File | undefined) {
    if (busy) return;
    setResult(null);
    setReport(null);
    setMatrix(null);
    setFileError(null);
    if (!file) return;
    // Excel keeps a time of day as a date in 1899 and a day as a date: the reader turns them into text.
    const read = await readMatrixFile(file, { times: true, dates: true });
    if (!read.ok) {
      setFileError({
        name: 'file',
        message: t(`culture.excel.files.${read.code}` as 'culture.excel.files.unreadable'),
      });
      document.getElementById('culture-excel-file')?.focus();
      return;
    }
    setMatrix(read.matrix);
    const checked = await run(() => importShows(read.matrix, mode, true), '');
    if (checked) setReport(checked.value);
  }
  const apply = async () => {
    if (!matrix || busy) return;
    const applied = await run(
      () =>
        importShows(matrix, mode, false, mode === 'replace' ? (report?.removed ?? 0) : undefined),
      '',
    );
    if (applied) {
      setReport(null);
      setResult(applied.value);
      setMatrix(null);
      onImported();
    }
  };
  // A replace that removes shows is asked about first: it is never silent.
  const start = () => {
    if (mode === 'replace' && (report?.removed ?? 0) > 0) setConfirming(true);
    else void apply();
  };
  return (
    <Card title={t('culture.excel.title')}>
      <div className={styles.row}>
        <button
          className={styles.ghost}
          type="button"
          onClick={() =>
            downloadMatrix(showExcelTemplate(customFields, 'uk').data, 'culture-template.xlsx')
          }
        >
          {t('culture.excel.template')}
        </button>
        <button
          className={styles.ghost}
          type="button"
          aria-disabled={incomplete || undefined}
          aria-describedby={incomplete ? 'culture-export-hint' : undefined}
          onClick={() =>
            !incomplete &&
            downloadMatrix(
              showExportMatrix(customFields, shows.map(toExport), 'uk'),
              'culture-shows.xlsx',
            )
          }
        >
          {t('culture.excel.export')}
        </button>
      </div>
      {incomplete ? (
        <p id="culture-export-hint" className={styles.hint}>
          {t('culture.excel.exportFiltered')}
        </p>
      ) : null}
      {canEdit ? (
        <>
          <p className={styles.hint}>{t('culture.excel.hint')}</p>
          {listFailed ? <p className={styles.error}>{t('culture.excel.listFailed')}</p> : null}
          <div className={styles.form}>
            <Field
              label={t('culture.excel.fileLabel')}
              name="file"
              error={fileError}
              forId="culture-excel-file"
            >
              {(_id, a) => (
                <input
                  id="culture-excel-file"
                  {...a}
                  type="file"
                  accept=".xlsx"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              )}
            </Field>
            <Field label={t('culture.excel.mode')}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={mode}
                  onChange={async (e) => {
                    if (busy) return;
                    const next = e.target.value as 'replace' | 'add';
                    setMode(next);
                    setReport(null);
                    // The plan depends on the mode: check the same file again.
                    if (matrix) {
                      const checked = await run(() => importShows(matrix, next, true), '');
                      if (checked) setReport(checked.value);
                    }
                  }}
                >
                  <option value="replace">{t('culture.excel.modeReplace')}</option>
                  <option value="add">{t('culture.excel.modeAdd')}</option>
                </select>
              )}
            </Field>
            <button
              className={styles.btn}
              type="button"
              aria-describedby="culture-apply-hint"
              aria-disabled={
                busy || !matrix || !report?.ok || (listFailed && mode === 'replace') || undefined
              }
              onClick={() => {
                if (!matrix || !report?.ok || (listFailed && mode === 'replace')) return;
                start();
              }}
            >
              {t('culture.excel.apply')}
            </button>
          </div>
          <p id="culture-apply-hint" className="sr-only">
            {t('culture.excel.applyHint')}
          </p>
          <Feedback error={error} message={message} />
          {result ? (
            <p role="status" tabIndex={-1} ref={resultRef} className={styles.status}>
              {tf('culture.excel.result', { shows: result.shows, removed: result.removed })}
            </p>
          ) : null}
          {report ? <ReportView report={report} /> : null}
          {confirming && report ? (
            <ConfirmDialog
              title={t('culture.excel.replaceTitle')}
              text={tf('culture.excel.replaceText', {
                removed: report.removed,
                marked: report.removedMarked,
                shows: report.shows,
                events: report.removedEvents.join(', '),
                from: dayName(report.removedFrom ?? ''),
                to: dayName(report.removedTo ?? ''),
              })}
              confirmLabel={t('culture.excel.replaceConfirm')}
              busy={busy}
              error={error}
              onCancel={() => setConfirming(false)}
              onConfirm={async () => {
                setConfirming(false);
                await apply();
              }}
            />
          ) : null}
        </>
      ) : null}
    </Card>
  );
}

function ReportView({ report }: { report: CultureImportReport }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!report.ok) list.current?.focus();
  }, [report]);
  if (!report.ok) {
    return (
      <>
        <p role="alert" className={styles.error}>
          {tf('culture.excel.errorsFound', { n: report.errors.length })}
        </p>
        <div
          ref={list}
          tabIndex={-1}
          role="region"
          aria-label={t('culture.excel.reportCaption')}
          className={styles.tableWrap}
        >
          <table className={styles.table}>
            <caption className="sr-only">{t('culture.excel.reportCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('culture.excel.colRow')}</th>
                <th scope="col">{t('culture.excel.colColumn')}</th>
                <th scope="col">{t('culture.excel.colProblem')}</th>
              </tr>
            </thead>
            <tbody>
              {report.errors.map((e, i) => (
                <tr key={i}>
                  <td data-label={t('culture.excel.colRow')}>
                    {e.row === 0 ? t('common.dash') : e.row}
                  </td>
                  <td data-label={t('culture.excel.colColumn')}>{columnOf(e.key)}</td>
                  <td data-label={t('culture.excel.colProblem')}>{codeOf(e.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.truncated ? <p className={styles.hint}>{t('culture.excel.truncated')}</p> : null}
      </>
    );
  }
  return (
    <p role="status" className={styles.status}>
      {tf('culture.excel.checked', {
        shows: report.shows,
        events: report.events,
        newEvents: report.newEvents.length,
        updated: report.updatedEvents,
        venues: report.venues,
        newVenues: report.newVenues.length,
        removed: report.removed,
        updatedShows: report.updatedShows,
        updatedMarked: report.updatedMarked,
        dups: report.duplicates,
      })}
    </p>
  );
}

const COLUMNS = new Set([
  'event',
  'venue',
  'date',
  'start',
  'end',
  'price',
  'status',
  'note',
  'kind',
  'age',
  'duration',
]);
/** The Ukrainian name of a column of the template; an own field (`x_…`) keeps its key. */
function columnOf(key: string | null): string {
  if (key === null) return t('common.dash');
  return COLUMNS.has(key)
    ? t(`culture.excel.columns.${key}` as 'culture.excel.columns.event')
    : key;
}

const CODES = new Set([
  'empty_file',
  'header_not_found',
  'column_missing',
  'column_duplicate',
  'too_many_rows',
  'too_many_columns',
  'cell_too_long',
  'invalid_cell',
  'required',
  'not_in_options',
  'out_of_range',
  'too_long',
  'unsafe_text',
  'not_a_number',
  'bad_time',
  'time_order',
  'date_too_old',
  'duplicate_slot',
  'event_conflict',
  'end_required',
  'event_other_branch',
  'venue_other_branch',
]);
function codeOf(c: string): string {
  return t(
    (CODES.has(c)
      ? `culture.excel.codes.${c}`
      : 'culture.excel.codes.other') as 'culture.excel.codes.other',
  );
}
