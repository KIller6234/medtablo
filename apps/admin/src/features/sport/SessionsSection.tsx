import { useEffect, useRef, useState, type FormEvent } from 'react';
import { sessionExcelTemplate, sessionExportMatrix, type ExportSession } from '@medtablo/shared';
import {
  createSession,
  deleteSession,
  importSessions,
  listSessions,
  type SportCustomField,
  type SportImportReport,
  type SportSection,
  type SportSession,
  type SportVenue,
} from '../../api/sport.js';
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
import sport from './Sport.module.css';
import { sectionAge, weekName, weekdayName } from './parts.js';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const timeOf = (s: { startTime: string; endTime: string }) => `${s.startTime}–${s.endTime}`;

export function SessionsSection({
  sections,
  venues,
  customFields,
  canEdit,
  onChanged,
}: {
  sections: SportSection[];
  venues: SportVenue[];
  customFields: SportCustomField[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [truncated, setTruncated] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [removing, setRemoving] = useState<SportSession | null>(null);
  const [filter, setFilter] = useState({ sectionId: '', venueId: '' });
  const [sessions, setSessions] = useState<SportSession[]>([]);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({
    sectionId: '',
    venueId: '',
    weekday: 1,
    startTime: '09:00',
    endTime: '10:00',
    coach: '',
    week: 'all' as 'all' | 'odd' | 'even',
    note: '',
  });
  const [extra, setExtra] = useState<Record<string, string>>({});
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    const ctl = new AbortController();
    listSessions(filter, ctl.signal).then(
      (r) => {
        setSessions(r.items);
        setTruncated(r.truncated);
        setLoadFailed(false);
      },
      (e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setLoadFailed(true);
      },
    );
    return () => ctl.abort();
  }, [filter, tick]);

  const sectionId = form.sectionId || sections[0]?.id || '';
  const venueId = form.venueId || venues[0]?.id || '';
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const filled = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== ''));
    const done = await run(() =>
      createSession({
        ...form,
        sectionId,
        venueId,
        ...(Object.keys(filled).length ? { extra: filled } : {}),
      }),
    );
    if (done) {
      setForm({ ...form, coach: '', note: '' });
      setExtra({});
      reload();
      onChanged();
    }
  };
  const ready = sections.length > 0 && venues.length > 0;

  return (
    <>
      <Card title={t('sport.sessions.title')}>
        <div className={sport.ageRow} role="group" aria-label={t('sport.sessions.filters')}>
          <Field label={t('sport.sessions.section')}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={filter.sectionId}
                onChange={(e) => setFilter({ ...filter, sectionId: e.target.value })}
              >
                <option value="">{t('sport.sessions.allSections')}</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('sport.sessions.venue')}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={filter.venueId}
                onChange={(e) => setFilter({ ...filter, venueId: e.target.value })}
              >
                <option value="">{t('sport.sessions.allVenues')}</option>
                {venues.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {loadFailed ? (
          <div role="alert" className={styles.error}>
            <p>{t('sport.sessions.loadFailed')}</p>
            <button className={styles.ghost} type="button" onClick={reload}>
              {t('common.retry')}
            </button>
          </div>
        ) : null}
        {sessions.length === 0 && loadFailed ? null : sessions.length === 0 ? (
          <EmptyState title={t('sport.sessions.empty')} text={t('sport.sessions.emptyText')} />
        ) : (
          <TableWrap label={t('sport.sessions.table')}>
            <table className={styles.table}>
              <caption className="sr-only">{t('sport.sessions.table')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('sport.sessions.section')}</th>
                  <th scope="col">{t('sport.sections.age')}</th>
                  <th scope="col">{t('sport.sessions.venue')}</th>
                  <th scope="col">{t('sport.sessions.weekday')}</th>
                  <th scope="col">{t('sport.sessions.time')}</th>
                  <th scope="col">{t('sport.sessions.coach')}</th>
                  <th scope="col">{t('sport.sessions.weekKind')}</th>
                  {canEdit ? (
                    <th scope="col">
                      <span className="sr-only">{t('education.actions')}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td data-label={t('sport.sessions.section')}>{s.sectionName}</td>
                    <td data-label={t('sport.sections.age')}>{sectionAge(s)}</td>
                    <td data-label={t('sport.sessions.venue')}>{s.venueName}</td>
                    <td data-label={t('sport.sessions.weekday')}>{weekdayName(s.weekday)}</td>
                    <td data-label={t('sport.sessions.time')}>{timeOf(s)}</td>
                    <td data-label={t('sport.sessions.coach')}>{s.coach}</td>
                    <td data-label={t('sport.sessions.weekKind')}>{weekName(s.week)}</td>
                    {canEdit ? (
                      <td data-label={t('education.actions')}>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('sport.sessions.removeLabel', {
                            section: s.sectionName,
                            day: weekdayName(s.weekday),
                            time: timeOf(s),
                          })}
                          onClick={() => setRemoving(s)}
                        >
                          {t('sport.sessions.remove')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {sessions.length > 0 ? (
          <p role="status" className={styles.hint}>
            {tf('sport.sessions.shown', { n: sessions.length })}
          </p>
        ) : null}
        {truncated ? (
          <p role="alert" className={styles.error}>
            {t('sport.sessions.truncated')}
          </p>
        ) : null}
        {canEdit && !ready ? <p className={styles.hint}>{t('sport.needVenueAndSection')}</p> : null}
        {canEdit && ready ? (
          <form className={styles.form} onSubmit={add}>
            <Field label={t('sport.sessions.section')} name="sectionId" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={sectionId}
                  onChange={(e) => setForm({ ...form, sectionId: e.target.value })}
                >
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('sport.sessions.venue')} name="venueId" error={fieldError}>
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
            <Field label={t('sport.sessions.weekday')} name="weekday" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={form.weekday}
                  onChange={(e) => setForm({ ...form, weekday: Number(e.target.value) })}
                >
                  {WEEKDAYS.map((d) => (
                    <option key={d} value={d}>
                      {weekdayName(d)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <div className={sport.times}>
              <Field label={t('sport.sessions.start')} name="startTime" error={fieldError}>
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
              <Field label={t('sport.sessions.end')} name="endTime" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    required
                    value={form.endTime}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label={t('sport.sessions.coach')} name="coach" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.coach}
                  maxLength={80}
                  onChange={(e) => setForm({ ...form, coach: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('sport.sessions.weekKind')} name="week" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={form.week}
                  onChange={(e) =>
                    setForm({ ...form, week: e.target.value as 'all' | 'odd' | 'even' })
                  }
                >
                  {(['all', 'odd', 'even'] as const).map((w) => (
                    <option key={w} value={w}>
                      {weekName(w)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('sport.sessions.note')} name="note" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.note}
                  maxLength={120}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                />
              )}
            </Field>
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
              {t('sport.sessions.add')}
            </button>
          </form>
        ) : null}
        {canEdit ? <p className={styles.hint}>{t('sport.sessions.coachConsent')}</p> : null}
        <Feedback error={error} message={message} />
        {removing ? (
          <ConfirmDialog
            title={tf('sport.sessions.confirmTitle', { section: removing.sectionName })}
            text={t('sport.sessions.confirmText')}
            confirmLabel={t('sport.sessions.remove')}
            busy={busy}
            error={error}
            onCancel={() => setRemoving(null)}
            onConfirm={async () => {
              if (await run(() => deleteSession(removing.id), t('education.deleted'))) {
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
        sessions={sessions}
        listFailed={loadFailed}
        filtered={filter.sectionId !== '' || filter.venueId !== ''}
        onImported={() => {
          reload();
          onChanged();
        }}
      />
    </>
  );
}

function ExcelCard({
  customFields,
  canEdit,
  sessions,
  filtered,
  listFailed,
  onImported,
}: {
  customFields: SportCustomField[];
  canEdit: boolean;
  sessions: SportSession[];
  filtered: boolean;
  /** The list of sessions did not load: a replace would work blind, so it waits for a retry. */
  listFailed: boolean;
  onImported: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [result, setResult] = useState<SportImportReport | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);
  const [mode, setMode] = useState<'replace' | 'add'>('replace');
  const [matrix, setMatrix] = useState<unknown[][] | null>(null);
  const [report, setReport] = useState<SportImportReport | null>(null);
  const [fileError, setFileError] = useState<FieldError | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function onFile(file: File | undefined) {
    if (busy) return;
    setResult(null);
    setReport(null);
    setMatrix(null);
    setFileError(null);
    if (!file) return;
    // Excel keeps a time of day as a date in 1899: the reader turns it into HH:MM.
    const read = await readMatrixFile(file, { times: true });
    if (!read.ok) {
      setFileError({
        name: 'file',
        message: t(`sport.excel.files.${read.code}` as 'sport.excel.files.unreadable'),
      });
      document.getElementById('sport-excel-file')?.focus();
      return;
    }
    setMatrix(read.matrix);
    const checked = await run(() => importSessions(read.matrix, mode, true), '');
    if (checked) setReport(checked.value);
  }
  const apply = async () => {
    if (!matrix || busy) return;
    const applied = await run(
      () =>
        importSessions(
          matrix,
          mode,
          false,
          mode === 'replace'
            ? { removed: report?.removed ?? 0, removedChanges: report?.removedChanges ?? 0 }
            : undefined,
        ),
      '',
    );
    if (applied) {
      // The result is its own status (focused); the preview it came from is gone.
      setReport(null);
      setResult(applied.value);
      setMatrix(null);
      onImported();
    }
  };
  // A replace that removes sessions is asked about first: it is never silent.
  const start = () => {
    if (mode === 'replace' && ((report?.removed ?? 0) > 0 || (report?.removedChanges ?? 0) > 0)) {
      setConfirming(true);
    } else void apply();
  };
  return (
    <Card title={t('sport.excel.title')}>
      <div className={styles.row}>
        <button
          className={styles.ghost}
          type="button"
          onClick={() =>
            downloadMatrix(sessionExcelTemplate(customFields, 'uk').data, 'sport-template.xlsx')
          }
        >
          {t('sport.excel.template')}
        </button>
        <button
          className={styles.ghost}
          type="button"
          aria-disabled={filtered || undefined}
          aria-describedby={filtered ? 'sport-export-hint' : undefined}
          onClick={() =>
            !filtered &&
            downloadMatrix(
              sessionExportMatrix(customFields, sessions.map(toExport), 'uk'),
              'sport-sessions.xlsx',
            )
          }
        >
          {t('sport.excel.export')}
        </button>
      </div>
      {filtered ? (
        <p id="sport-export-hint" className={styles.hint}>
          {t('sport.excel.exportFiltered')}
        </p>
      ) : null}
      {canEdit ? (
        <>
          <p className={styles.hint}>{t('sport.excel.hint')}</p>
          {listFailed ? <p className={styles.error}>{t('sport.excel.listFailed')}</p> : null}
          <div className={styles.form}>
            <Field
              label={t('sport.excel.fileLabel')}
              name="file"
              error={fileError}
              forId="sport-excel-file"
            >
              {(_id, a) => (
                <input
                  id="sport-excel-file"
                  {...a}
                  type="file"
                  accept=".xlsx"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              )}
            </Field>
            <Field label={t('sport.excel.mode')}>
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
                      const checked = await run(() => importSessions(matrix, next, true), '');
                      if (checked) setReport(checked.value);
                    }
                  }}
                >
                  <option value="replace">{t('sport.excel.modeReplace')}</option>
                  <option value="add">{t('sport.excel.modeAdd')}</option>
                </select>
              )}
            </Field>
            <button
              className={styles.btn}
              type="button"
              aria-disabled={
                busy || !matrix || !report?.ok || (listFailed && mode === 'replace') || undefined
              }
              onClick={() => {
                if (!matrix || !report?.ok || (listFailed && mode === 'replace')) return;
                start();
              }}
            >
              {t('sport.excel.apply')}
            </button>
          </div>
          <Feedback error={error} message={message} />
          {result ? (
            <p role="status" tabIndex={-1} ref={resultRef} className={styles.status}>
              {tf('sport.excel.result', {
                sessions: result.sessions,
                removed: result.removed,
                changes: result.removedChanges,
              })}
            </p>
          ) : null}
          {report ? <ReportView report={report} /> : null}
          {confirming && report ? (
            <ConfirmDialog
              title={t('sport.excel.replaceTitle')}
              text={tf('sport.excel.replaceText', {
                removed: report.removed,
                changes: report.removedChanges,
                sessions: report.sessions,
              })}
              confirmLabel={t('sport.excel.replaceConfirm')}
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

function toExport(s: SportSession): ExportSession {
  return {
    section: s.sectionName,
    venue: s.venueName,
    weekday: s.weekday,
    startTime: s.startTime,
    endTime: s.endTime,
    coach: s.coach,
    week: s.week,
    note: s.note,
    ageMin: s.ageMin,
    ageMax: s.ageMax,
    level: s.level,
    extra: s.extra,
  };
}

function ReportView({ report }: { report: SportImportReport }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!report.ok) list.current?.focus();
  }, [report]);
  if (!report.ok) {
    return (
      <>
        <p role="alert" className={styles.error}>
          {tf('sport.excel.errorsFound', { n: report.errors.length })}
        </p>
        <div
          ref={list}
          tabIndex={-1}
          role="region"
          aria-label={t('sport.excel.reportCaption')}
          className={styles.tableWrap}
        >
          <table className={styles.table}>
            <caption className="sr-only">{t('sport.excel.reportCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('sport.excel.colRow')}</th>
                <th scope="col">{t('sport.excel.colColumn')}</th>
                <th scope="col">{t('sport.excel.colProblem')}</th>
              </tr>
            </thead>
            <tbody>
              {report.errors.map((e, i) => (
                <tr key={i}>
                  <td data-label={t('sport.excel.colRow')}>
                    {e.row === 0 ? t('common.dash') : e.row}
                  </td>
                  <td data-label={t('sport.excel.colColumn')}>{columnOf(e.key)}</td>
                  <td data-label={t('sport.excel.colProblem')}>{codeOf(e.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.truncated ? <p className={styles.hint}>{t('sport.excel.truncated')}</p> : null}
      </>
    );
  }
  return (
    <p role="status" className={styles.status}>
      {tf('sport.excel.checked', {
        sessions: report.sessions,
        sections: report.sections,
        newSections: report.newSections.length,
        updated: report.updatedSections,
        venues: report.venues,
        newVenues: report.newVenues.length,
        removed: report.removed,
        changes: report.removedChanges,
        dups: report.duplicates,
      })}
    </p>
  );
}

const COLUMNS = new Set([
  'section',
  'venue',
  'weekday',
  'start',
  'end',
  'coach',
  'week',
  'note',
  'age_from',
  'age_to',
  'level',
]);
/** The Ukrainian name of a column of the template; an own field (`x_…`) keeps its key. */
function columnOf(key: string | null): string {
  if (key === null) return t('common.dash');
  return COLUMNS.has(key) ? t(`sport.excel.columns.${key}` as 'sport.excel.columns.section') : key;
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
  'age_order',
  'section_conflict',
  'section_other_branch',
  'venue_other_branch',
]);
function codeOf(c: string): string {
  return t(
    (CODES.has(c)
      ? `sport.excel.codes.${c}`
      : 'sport.excel.codes.other') as 'sport.excel.codes.other',
  );
}
