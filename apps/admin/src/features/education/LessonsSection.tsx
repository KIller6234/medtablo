import { useEffect, useRef, useState, type FormEvent } from 'react';
import { lessonExcelTemplate, lessonExportMatrix, type ExportLesson } from '@medtablo/shared';
import {
  createLesson,
  deleteLesson,
  importLessons,
  listLessons,
  type EduCustomField,
  type EduGroup,
  type EduImportReport,
  type EduLesson,
} from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from './Education.module.css';
import {
  Card,
  Feedback,
  Field,
  type FieldError,
  focusHeading,
  TableWrap,
  useRun,
  weekName,
  weekdayName,
} from './parts.js';
import { downloadMatrix, readMatrixFile } from './excel.js';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export function LessonsSection({
  groups,
  customFields,
  canEdit,
  onChanged,
}: {
  groups: EduGroup[];
  customFields: EduCustomField[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [truncated, setTruncated] = useState(false);
  const [removing, setRemoving] = useState<EduLesson | null>(null);
  const [filter, setFilter] = useState('');
  const [lessons, setLessons] = useState<EduLesson[]>([]);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({
    groupId: '',
    weekday: 1,
    lessonNumber: 1,
    subject: '',
    teacher: '',
    room: '',
    week: 'all' as 'all' | 'odd' | 'even',
  });
  const [extra, setExtra] = useState<Record<string, string>>({});
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    const ctl = new AbortController();
    listLessons(filter || undefined, ctl.signal).then(
      (r) => {
        setLessons(r.items);
        setTruncated(r.truncated);
      },
      () => undefined,
    );
    return () => ctl.abort();
  }, [filter, tick]);

  const groupId = form.groupId || groups[0]?.id || '';
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const filled = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== ''));
    const done = await run(() =>
      createLesson({ ...form, groupId, ...(Object.keys(filled).length ? { extra: filled } : {}) }),
    );
    if (done) {
      setForm({ ...form, subject: '', teacher: '', room: '' });
      setExtra({});
      reload();
      onChanged();
    }
  };
  const num = (key: 'weekday' | 'lessonNumber') => (e: { target: { value: string } }) =>
    setForm({ ...form, [key]: Number(e.target.value) });

  return (
    <>
      <Card title={t('education.lessons.title')}>
        <Field label={t('education.lessons.group')}>
          {(id, a) => (
            <select id={id} {...a} value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">{t('education.lessons.allGroups')}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {lessons.length === 0 ? (
          <EmptyState
            title={t('education.lessons.empty')}
            text={t('education.lessons.emptyText')}
          />
        ) : (
          <TableWrap label={t('education.lessons.table')}>
            <table className={styles.table}>
              <caption className="sr-only">{t('education.lessons.table')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('education.lessons.group')}</th>
                  <th scope="col">{t('education.lessons.weekday')}</th>
                  <th scope="col">{t('education.lessons.number')}</th>
                  <th scope="col">{t('education.lessons.subject')}</th>
                  <th scope="col">{t('education.lessons.teacher')}</th>
                  <th scope="col">{t('education.lessons.room')}</th>
                  <th scope="col">{t('education.lessons.weekKind')}</th>
                  {canEdit ? (
                    <th scope="col">
                      <span className="sr-only">{t('education.actions')}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {lessons.map((l) => (
                  <tr key={l.id}>
                    <td data-label={t('education.lessons.group')}>{l.groupName}</td>
                    <td data-label={t('education.lessons.weekday')}>{weekdayName(l.weekday)}</td>
                    <td data-label={t('education.lessons.number')}>{l.lessonNumber}</td>
                    <td data-label={t('education.lessons.subject')}>{l.subject}</td>
                    <td data-label={t('education.lessons.teacher')}>{l.teacher}</td>
                    <td data-label={t('education.lessons.room')}>{l.room}</td>
                    <td data-label={t('education.lessons.weekKind')}>{weekName(l.week)}</td>
                    {canEdit ? (
                      <td data-label={t('education.actions')}>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('education.lessons.removeLabel', { subject: l.subject })}
                          onClick={() => setRemoving(l)}
                        >
                          {t('education.lessons.remove')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        {truncated ? (
          <p role="status" className={styles.error}>
            {t('education.lessons.truncated')}
          </p>
        ) : null}
        {canEdit && groups.length === 0 ? (
          <p className={styles.hint}>{t('education.needGroup')}</p>
        ) : null}
        {canEdit && groups.length > 0 ? (
          <form className={styles.form} onSubmit={add}>
            <Field label={t('education.lessons.group')}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={groupId}
                  onChange={(e) => setForm({ ...form, groupId: e.target.value })}
                >
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('education.lessons.weekday')}>
              {(id, a) => (
                <select id={id} {...a} value={form.weekday} onChange={num('weekday')}>
                  {WEEKDAYS.map((d) => (
                    <option key={d} value={d}>
                      {weekdayName(d)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('education.lessons.number')}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  type="number"
                  min={1}
                  max={14}
                  value={form.lessonNumber}
                  onChange={num('lessonNumber')}
                />
              )}
            </Field>
            <Field label={t('education.lessons.subject')} name="subject" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.subject}
                  maxLength={80}
                  required
                  onChange={(e) => setForm({ ...form, subject: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('education.lessons.teacher')} name="teacher" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.teacher}
                  maxLength={80}
                  onChange={(e) => setForm({ ...form, teacher: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('education.lessons.room')} name="room" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.room}
                  maxLength={16}
                  onChange={(e) => setForm({ ...form, room: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('education.lessons.weekKind')}>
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
            {customFields.map((f) => (
              <Field key={f.key} label={f.label.uk}>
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
              {t('education.lessons.add')}
            </button>
          </form>
        ) : null}
        {canEdit ? <p className={styles.hint}>{t('education.lessons.teacherConsent')}</p> : null}
        <Feedback error={error} message={message} />
        {removing ? (
          <ConfirmDialog
            title={tf('education.lessons.confirmTitle', { subject: removing.subject })}
            text={t('education.lessons.confirmText')}
            confirmLabel={t('education.lessons.remove')}
            busy={busy}
            error={error}
            onCancel={() => setRemoving(null)}
            onConfirm={async () => {
              if (await run(() => deleteLesson(removing.id), t('education.deleted'))) {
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
        lessons={lessons}
        filtered={filter !== ''}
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
  lessons,
  filtered,
  onImported,
}: {
  customFields: EduCustomField[];
  canEdit: boolean;
  lessons: EduLesson[];
  filtered: boolean;
  onImported: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [mode, setMode] = useState<'replace' | 'add'>('replace');
  const [matrix, setMatrix] = useState<unknown[][] | null>(null);
  const [report, setReport] = useState<EduImportReport | null>(null);
  const [fileError, setFileError] = useState<FieldError | null>(null);
  const [confirming, setConfirming] = useState(false);
  const custom = customFields;

  async function onFile(file: File | undefined) {
    setReport(null);
    setMatrix(null);
    setFileError(null);
    if (!file) return;
    const read = await readMatrixFile(file);
    if (!read.ok) {
      setFileError({
        name: 'file',
        message: t(`education.excel.files.${read.code}` as 'education.excel.files.unreadable'),
      });
      document.getElementById('edu-excel-file')?.focus();
      return;
    }
    setMatrix(read.matrix);
    const checked = await run(() => importLessons(read.matrix, mode, true), '');
    if (checked) setReport(checked.value);
  }
  const apply = async () => {
    if (!matrix || busy) return;
    const done = await run(() => importLessons(matrix, mode, false), '');
    if (done) {
      setReport(done.value);
      setMatrix(null);
      onImported();
      focusHeading();
    }
  };
  // A replace that removes lessons is asked about first: it is never silent.
  const start = () => {
    if (mode === 'replace' && (report?.removed ?? 0) > 0) setConfirming(true);
    else void apply();
  };
  return (
    <Card title={t('education.excel.title')}>
      <div className={styles.row}>
        <button
          className={styles.ghost}
          type="button"
          onClick={() =>
            downloadMatrix(lessonExcelTemplate(custom, 'uk').data, 'education-template.xlsx')
          }
        >
          {t('education.excel.template')}
        </button>
        <button
          className={styles.ghost}
          type="button"
          disabled={filtered}
          onClick={() =>
            downloadMatrix(
              lessonExportMatrix(custom, lessons.map(toExport), 'uk'),
              'education-lessons.xlsx',
            )
          }
        >
          {t('education.excel.export')}
        </button>
      </div>
      {canEdit ? (
        <>
          <div className={styles.form}>
            <Field
              label={t('education.excel.fileLabel')}
              name="file"
              error={fileError}
              forId="edu-excel-file"
            >
              {(_id, a) => (
                <input
                  id="edu-excel-file"
                  {...a}
                  type="file"
                  accept=".xlsx"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              )}
            </Field>
            <Field label={t('education.excel.mode')}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={mode}
                  disabled={busy}
                  onChange={async (e) => {
                    const next = e.target.value as 'replace' | 'add';
                    setMode(next);
                    setReport(null);
                    // The plan depends on the mode: check the same file again.
                    if (matrix) {
                      const checked = await run(() => importLessons(matrix, next, true), '');
                      if (checked) setReport(checked.value);
                    }
                  }}
                >
                  <option value="replace">{t('education.excel.modeReplace')}</option>
                  <option value="add">{t('education.excel.modeAdd')}</option>
                </select>
              )}
            </Field>
            <button
              className={styles.btn}
              type="button"
              aria-disabled={busy || !matrix || !report?.ok || undefined}
              onClick={() => {
                if (!matrix || !report?.ok) return;
                start();
              }}
            >
              {t('education.excel.apply')}
            </button>
          </div>
          <Feedback error={error} message={message} />
          {report ? <ReportView report={report} /> : null}
          {confirming && report ? (
            <ConfirmDialog
              title={t('education.excel.replaceTitle')}
              text={tf('education.excel.replaceText', {
                removed: report.removed,
                lessons: report.lessons,
              })}
              confirmLabel={t('education.excel.replaceConfirm')}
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

function toExport(l: EduLesson): ExportLesson {
  return {
    group: l.groupName,
    weekday: l.weekday,
    lessonNumber: l.lessonNumber,
    subject: l.subject,
    teacher: l.teacher,
    room: l.room,
    week: l.week,
    extra: l.extra,
  };
}

function ReportView({ report }: { report: EduImportReport }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!report.ok) list.current?.focus();
  }, [report]);
  if (!report.ok) {
    return (
      <>
        <p role="alert" className={styles.error}>
          {tf('education.excel.errorsFound', { n: report.errors.length })}
        </p>
        <div
          ref={list}
          tabIndex={-1}
          role="region"
          aria-label={t('education.excel.reportCaption')}
          className={styles.tableWrap}
        >
          <table className={styles.table}>
            <caption className="sr-only">{t('education.excel.reportCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('education.excel.colRow')}</th>
                <th scope="col">{t('education.excel.colColumn')}</th>
                <th scope="col">{t('education.excel.colProblem')}</th>
              </tr>
            </thead>
            <tbody>
              {report.errors.map((e, i) => (
                <tr key={i}>
                  <td data-label={t('education.excel.colRow')}>
                    {e.row === 0 ? t('common.dash') : e.row}
                  </td>
                  <td data-label={t('education.excel.colColumn')}>{columnOf(e.key)}</td>
                  <td data-label={t('education.excel.colProblem')}>{codeOf(e.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.truncated ? <p className={styles.hint}>{t('education.excel.truncated')}</p> : null}
      </>
    );
  }
  return (
    <p role="status" className={styles.status}>
      {tf('education.excel.checked', {
        lessons: report.lessons,
        groups: report.groups,
        fresh: report.newGroups.length,
        removed: report.removed,
        dups: report.duplicates,
      })}
    </p>
  );
}

const COLUMNS = new Set(['group', 'weekday', 'lesson', 'subject', 'teacher', 'room', 'week']);
/** The Ukrainian name of a column of the template; an own field (`x_…`) keeps its key. */
function columnOf(key: string | null): string {
  if (key === null) return t('common.dash');
  return COLUMNS.has(key)
    ? t(`education.excel.columns.${key}` as 'education.excel.columns.group')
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
  'group_other_branch',
]);
function codeOf(c: string): string {
  return t(
    (CODES.has(c)
      ? `education.excel.codes.${c}`
      : 'education.excel.codes.other') as 'education.excel.codes.other',
  );
}
