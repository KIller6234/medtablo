import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  TRANSPORT_STATUSES,
  dayBit,
  departureExcelTemplate,
  departureExportMatrix,
  type ExportDeparture,
} from '@medtablo/shared';
import {
  createDeparture,
  deleteDeparture,
  cleanupPast,
  importDepartures,
  listDepartures,
  updateDeparture,
  type TransportCustomField,
  type TransportDeparture,
  type TransportImportReport,
  type TransportRoute,
  type TransportStatusValue,
  type TransportStop,
} from '../../api/transport.js';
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
import local from './Transport.module.css';
import { Dash, statusName, todayKyiv, whenText } from './parts.js';

const WEEK = [1, 2, 3, 4, 5, 6, 7] as const;
const label = (d: TransportDeparture) => ({ route: d.routeName, stop: d.stopName, time: d.time });
const delayOf = (v: string): number | null => (v.trim() === '' ? null : Number(v));

export function DeparturesSection({
  routes,
  stops,
  customFields,
  canEdit,
  onChanged,
  onOpenChanges,
}: {
  routes: TransportRoute[];
  stops: TransportStop[];
  customFields: TransportCustomField[];
  canEdit: boolean;
  onChanged: () => void;
  /** Opens the tab of changes of one date (a weekly row's status is for every day). */
  onOpenChanges: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [truncated, setTruncated] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [cleanup, setCleanup] = useState('');
  const [removing, setRemoving] = useState<TransportDeparture | null>(null);
  const [filter, setFilter] = useState({ routeId: '', stopId: '' });
  const [items, setItems] = useState<TransportDeparture[]>([]);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({
    routeId: '',
    stopId: '',
    repeat: 'weekly' as 'weekly' | 'date',
    days: [1, 2, 3, 4, 5] as number[],
    date: todayKyiv(),
    time: '12:00',
    arrive: '',
    platform: '',
    status: 'scheduled' as TransportStatusValue,
    delay: '',
    note: '',
  });
  const [extra, setExtra] = useState<Record<string, string>>({});
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    const ctl = new AbortController();
    listDepartures(filter, ctl.signal).then(
      (r) => {
        setItems(r.items);
        setTruncated(r.truncated);
        setLoadFailed(false);
      },
      (e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setLoadFailed(true);
      },
    );
    return () => ctl.abort();
  }, [filter, tick]);

  const routeId = form.routeId || routes[0]?.id || '';
  const stopId = form.stopId || stops[0]?.id || '';
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const filled = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== ''));
    const weekly = form.repeat === 'weekly';
    const done = await run(() =>
      createDeparture({
        routeId,
        stopId,
        platform: form.platform,
        days: weekly ? form.days.reduce((m, d) => m | dayBit(d), 0) : 0,
        date: weekly ? null : form.date,
        time: form.time,
        arrive: form.arrive,
        status: form.status,
        delayMin: form.status === 'delayed' ? delayOf(form.delay) : null,
        note: form.note,
        ...(Object.keys(filled).length ? { extra: filled } : {}),
      }),
    );
    if (done) {
      setForm({ ...form, arrive: '', platform: '', note: '', delay: '', status: 'scheduled' });
      setExtra({});
      reload();
      onChanged();
    }
  };

  // A new state is chosen in the select and saved with its own button: a slip of the arrow keys never cancels a
  // trip. The result and an error stay in the row they are about.
  const [draft, setDraft] = useState<
    Record<string, { status: TransportStatusValue; delay: string }>
  >({});
  const [rowNote, setRowNote] = useState<Record<string, { text: string; error: boolean }>>({});
  const [rowBusy, setRowBusy] = useState(false);
  const saveStatus = async (d: TransportDeparture) => {
    const next = draft[d.id];
    if (rowBusy || !next) return;
    setRowBusy(true);
    try {
      await updateDeparture(d.id, {
        status: next.status,
        delayMin: next.status === 'delayed' ? delayOf(next.delay) : null,
      });
      setDraft((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== d.id)));
      setRowNote((n) => ({
        ...n,
        [d.id]: {
          error: false,
          text: tf('transport.departures.statusChanged', {
            ...label(d),
            status: statusName(next.status),
          }),
        },
      }));
      reload();
      setTimeout(() => document.getElementById(`transport-status-${d.id}`)?.focus(), 0);
    } catch (e) {
      setRowNote((n) => ({
        ...n,
        [d.id]: { error: true, text: e instanceof Error ? e.message : t('common.error') },
      }));
    } finally {
      setRowBusy(false);
    }
  };
  const changed = (d: TransportDeparture) => {
    const x = draft[d.id];
    return (
      x !== undefined &&
      (x.status !== d.status || (x.status === 'delayed' && x.delay !== String(d.delayMin ?? '')))
    );
  };
  const ready = routes.length > 0 && stops.length > 0;
  const filtered = filter.routeId !== '' || filter.stopId !== '';

  return (
    <>
      <Card title={t('transport.departures.title')}>
        <div className={local.row2} role="group" aria-label={t('transport.departures.filters')}>
          <Field label={t('transport.departures.route')}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={filter.routeId}
                onChange={(e) => setFilter({ ...filter, routeId: e.target.value })}
              >
                <option value="">{t('transport.departures.allRoutes')}</option>
                {routes.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('transport.departures.stop')}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={filter.stopId}
                onChange={(e) => setFilter({ ...filter, stopId: e.target.value })}
              >
                <option value="">{t('transport.departures.allStops')}</option>
                {stops.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {loadFailed ? (
          <div role="alert" className={styles.error}>
            <p>{t('transport.departures.loadFailed')}</p>
            <button className={styles.ghost} type="button" onClick={reload}>
              {t('common.retry')}
            </button>
          </div>
        ) : null}
        {items.length === 0 && loadFailed ? null : items.length === 0 ? (
          <EmptyState
            title={t('transport.departures.empty')}
            text={t('transport.departures.emptyText')}
          />
        ) : (
          <TableWrap label={t('transport.departures.table')}>
            <table className={`${styles.table} ${local.wide}`}>
              <caption className="sr-only">{t('transport.departures.table')}</caption>
              <thead>
                <tr>
                  <th scope="col">{t('transport.departures.time')}</th>
                  <th scope="col">{t('transport.departures.route')}</th>
                  <th scope="col">{t('transport.departures.stop')}</th>
                  <th scope="col">{t('transport.departures.days')}</th>
                  <th scope="col">{t('transport.departures.platform')}</th>
                  <th scope="col">{t('transport.departures.status')}</th>
                  {canEdit ? (
                    <th scope="col">
                      <span className="sr-only">{t('education.actions')}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {items.map((d) => {
                  const x = draft[d.id] ?? {
                    status: d.status,
                    delay: d.delayMin === null ? '' : String(d.delayMin),
                  };
                  return (
                    <tr key={d.id}>
                      <td data-label={t('transport.departures.time')}>{d.time}</td>
                      <td data-label={t('transport.departures.route')}>{d.routeName}</td>
                      <td data-label={t('transport.departures.stop')}>{d.stopName}</td>
                      <td data-label={t('transport.departures.days')}>{whenText(d)}</td>
                      <td data-label={t('transport.departures.platform')}>
                        {d.platform || <Dash />}
                      </td>
                      <td data-label={t('transport.departures.status')}>
                        {canEdit ? (
                          <div className={styles.row}>
                            <select
                              id={`transport-status-${d.id}`}
                              value={x.status}
                              aria-label={tf('transport.departures.statusLabel', label(d))}
                              aria-invalid={rowNote[d.id]?.error ? 'true' : undefined}
                              aria-describedby={`transport-status-note-${d.id}`}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  [d.id]: { ...x, status: e.target.value as TransportStatusValue },
                                })
                              }
                            >
                              {TRANSPORT_STATUSES.map((v) => (
                                <option key={v} value={v}>
                                  {statusName(v)}
                                </option>
                              ))}
                            </select>
                            {x.status === 'delayed' ? (
                              <span className={local.unit}>
                                <input
                                  type="number"
                                  min={1}
                                  max={1440}
                                  value={x.delay}
                                  aria-label={`${t('transport.departures.delay')}: ${d.routeName}, ${d.time}`}
                                  onChange={(e) =>
                                    setDraft({ ...draft, [d.id]: { ...x, delay: e.target.value } })
                                  }
                                />{' '}
                                <span aria-hidden="true">{t('transport.departures.min')}</span>
                              </span>
                            ) : null}
                            {d.days > 0 && changed(d) ? (
                              <span className={styles.hint}>
                                {t('transport.departures.weeklyHint')}{' '}
                                <button
                                  className={local.link}
                                  type="button"
                                  onClick={onOpenChanges}
                                >
                                  {t('transport.departures.weeklyLink')}
                                </button>
                              </span>
                            ) : null}
                            {changed(d) ? (
                              <button
                                className={styles.btn}
                                type="button"
                                aria-disabled={rowBusy || undefined}
                                aria-label={tf('transport.departures.saveStatusLabel', label(d))}
                                onClick={() => void saveStatus(d)}
                              >
                                {t('transport.departures.saveStatus')}
                              </button>
                            ) : null}
                          </div>
                        ) : d.status === 'delayed' ? (
                          tf('transport.departures.delayed', { n: d.delayMin ?? 0 })
                        ) : (
                          statusName(d.status)
                        )}
                        <span
                          id={`transport-status-note-${d.id}`}
                          role={rowNote[d.id]?.error ? 'alert' : 'status'}
                          className={rowNote[d.id]?.error ? styles.error : styles.hint}
                        >
                          {rowNote[d.id]?.text ?? ''}
                        </span>
                      </td>
                      {canEdit ? (
                        <td data-label={t('education.actions')}>
                          <button
                            className={styles.danger}
                            type="button"
                            aria-label={tf('transport.departures.removeLabel', label(d))}
                            onClick={() => setRemoving(d)}
                          >
                            {t('transport.departures.remove')}
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
        {items.length > 0 ? (
          <p role="status" className={styles.hint}>
            {tf('transport.departures.shown', { n: items.length })}
          </p>
        ) : null}
        {truncated ? (
          <p role="alert" className={styles.error}>
            {t('transport.departures.truncated')}
          </p>
        ) : null}
        <p className={styles.hint}>{t('transport.departures.boardLimit')}</p>
        {canEdit ? (
          <p>
            <button
              className={styles.ghost}
              type="button"
              aria-disabled={busy || undefined}
              onClick={async () => {
                if (busy) return;
                const done = await run(() => cleanupPast(), '');
                if (done) {
                  const r = done.value;
                  setCleanup(tf('transport.departures.cleaned', r));
                  reload();
                  onChanged();
                }
              }}
            >
              {t('transport.departures.cleanup')}
            </button>
          </p>
        ) : null}
        {cleanup ? (
          <p role="status" className={styles.hint}>
            {cleanup}
          </p>
        ) : null}
        {canEdit && !ready ? (
          <p className={styles.hint}>{t('transport.needStopAndRoute')}</p>
        ) : null}
        {canEdit && ready ? (
          <form className={styles.form} onSubmit={add}>
            <Field label={t('transport.departures.route')} name="routeId" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={routeId}
                  onChange={(e) => setForm({ ...form, routeId: e.target.value })}
                >
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('transport.departures.stop')} name="stopId" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={stopId}
                  onChange={(e) => setForm({ ...form, stopId: e.target.value })}
                >
                  {stops.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={t('transport.departures.repeat')} name="days" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={form.repeat}
                  onChange={(e) =>
                    setForm({ ...form, repeat: e.target.value as 'weekly' | 'date' })
                  }
                >
                  <option value="weekly">{t('transport.departures.repeatWeekly')}</option>
                  <option value="date">{t('transport.departures.repeatDate')}</option>
                </select>
              )}
            </Field>
            {form.repeat === 'weekly' ? (
              <fieldset
                className={local.days}
                aria-invalid={fieldError?.name === 'days' ? true : undefined}
                aria-describedby="transport-days-hint"
              >
                <legend>{t('transport.departures.daysLegend')}</legend>
                {WEEK.map((n) => (
                  <label key={n}>
                    <input
                      type="checkbox"
                      checked={form.days.includes(n)}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          days: e.target.checked
                            ? [...form.days, n]
                            : form.days.filter((x) => x !== n),
                        })
                      }
                    />{' '}
                    {t(`transport.departures.d${n}` as 'transport.departures.d1')}
                  </label>
                ))}
                <span id="transport-days-hint" className={styles.hint}>
                  {t('transport.departures.daysHint')}
                </span>
              </fieldset>
            ) : (
              <Field label={t('transport.departures.date')} name="date" error={fieldError}>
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
            )}
            <div className={local.row2}>
              <Field label={t('transport.departures.time')} name="time" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    required
                    value={form.time}
                    onChange={(e) => setForm({ ...form, time: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t('transport.departures.arrive')} name="arrive" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    value={form.arrive}
                    onChange={(e) => setForm({ ...form, arrive: e.target.value })}
                  />
                )}
              </Field>
            </div>
            <Field label={t('transport.departures.platform')} name="platform" error={fieldError}>
              {(id, a) => (
                <input
                  id={id}
                  {...a}
                  value={form.platform}
                  maxLength={20}
                  onChange={(e) => setForm({ ...form, platform: e.target.value })}
                />
              )}
            </Field>
            <Field label={t('transport.departures.status')} name="status" error={fieldError}>
              {(id, a) => (
                <select
                  id={id}
                  {...a}
                  value={form.status}
                  onChange={(e) =>
                    setForm({ ...form, status: e.target.value as TransportStatusValue })
                  }
                >
                  {TRANSPORT_STATUSES.map((v) => (
                    <option key={v} value={v}>
                      {statusName(v)}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {form.status === 'delayed' ? (
              <>
                <Field label={t('transport.departures.delay')} name="delayMin" error={fieldError}>
                  {(id, a) => (
                    <span className={local.unit}>
                      <input
                        id={id}
                        {...a}
                        type="number"
                        min={1}
                        max={1440}
                        required
                        value={form.delay}
                        aria-describedby={[a['aria-describedby'], 'transport-delay-hint']
                          .filter(Boolean)
                          .join(' ')}
                        onChange={(e) => setForm({ ...form, delay: e.target.value })}
                      />{' '}
                      <span aria-hidden="true">{t('transport.departures.min')}</span>
                    </span>
                  )}
                </Field>
                <p id="transport-delay-hint" className={styles.hint}>
                  {t('transport.departures.delayHint')}
                </p>
              </>
            ) : null}
            <Field label={t('transport.departures.note')} name="note" error={fieldError}>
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
              {t('transport.departures.add')}
            </button>
          </form>
        ) : null}
        <Feedback error={error} message={message} />
        {removing ? (
          <ConfirmDialog
            title={tf('transport.departures.confirmTitle', { route: removing.routeName })}
            text={t('transport.departures.confirmText')}
            confirmLabel={t('transport.departures.remove')}
            busy={busy}
            error={error}
            onCancel={() => setRemoving(null)}
            onConfirm={async () => {
              if (await run(() => deleteDeparture(removing.id), t('education.deleted'))) {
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
        items={items}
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

function toExport(d: TransportDeparture): ExportDeparture {
  return {
    route: d.routeName,
    stop: d.stopName,
    platform: d.platform,
    days: d.days,
    date: d.date,
    time: d.time,
    arrive: d.arrive,
    status: d.status,
    delayMin: d.delayMin,
    note: d.note,
    carrier: d.carrier,
    kind: d.kind,
    destination: d.destination,
    extra: d.extra,
  };
}

function ExcelCard({
  customFields,
  canEdit,
  items,
  incomplete,
  listFailed,
  onImported,
}: {
  customFields: TransportCustomField[];
  canEdit: boolean;
  items: TransportDeparture[];
  /** The list is filtered or cut: an export of it would be a partial file. */
  incomplete: boolean;
  /** The list did not load: a replace would work blind, so it waits for a retry. */
  listFailed: boolean;
  onImported: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [result, setResult] = useState<TransportImportReport | null>(null);
  const resultRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (result) resultRef.current?.focus();
  }, [result]);
  const [mode, setMode] = useState<'replace' | 'add'>('replace');
  const [matrix, setMatrix] = useState<unknown[][] | null>(null);
  const [report, setReport] = useState<TransportImportReport | null>(null);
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
        message: t(`transport.excel.files.${read.code}` as 'transport.excel.files.unreadable'),
      });
      document.getElementById('transport-excel-file')?.focus();
      return;
    }
    setMatrix(read.matrix);
    const checked = await run(() => importDepartures(read.matrix, mode, true), '');
    if (checked) setReport(checked.value);
  }
  const apply = async () => {
    if (!matrix || busy) return;
    const applied = await run(
      () =>
        importDepartures(
          matrix,
          mode,
          false,
          mode === 'replace'
            ? {
                removed: report?.removed ?? 0,
                removedChanges: report?.removedChanges ?? 0,
                removedMarked: report?.removedMarked ?? 0,
              }
            : undefined,
        ),
      '',
    );
    if (applied) {
      setReport(null);
      setResult(applied.value);
      setMatrix(null);
      onImported();
    }
  };
  // A replace that removes departures or their changes is asked about first: it is never silent.
  const start = () => {
    if (mode === 'replace' && ((report?.removed ?? 0) > 0 || (report?.removedChanges ?? 0) > 0)) {
      setConfirming(true);
    } else void apply();
  };
  return (
    <Card title={t('transport.excel.title')}>
      <div className={styles.row}>
        <button
          className={styles.ghost}
          type="button"
          onClick={() =>
            downloadMatrix(
              departureExcelTemplate(customFields, 'uk').data,
              'transport-template.xlsx',
            )
          }
        >
          {t('transport.excel.template')}
        </button>
        <button
          className={styles.ghost}
          type="button"
          aria-disabled={incomplete || undefined}
          aria-describedby={incomplete ? 'transport-export-hint' : undefined}
          onClick={() =>
            !incomplete &&
            downloadMatrix(
              departureExportMatrix(customFields, items.map(toExport), 'uk'),
              'transport-departures.xlsx',
            )
          }
        >
          {t('transport.excel.export')}
        </button>
      </div>
      {incomplete ? (
        <p id="transport-export-hint" className={styles.hint}>
          {t('transport.excel.exportFiltered')}
        </p>
      ) : null}
      {canEdit ? (
        <>
          <p className={styles.hint}>{t('transport.excel.hint')}</p>
          {listFailed ? <p className={styles.error}>{t('transport.excel.listFailed')}</p> : null}
          <div className={styles.form}>
            <Field
              label={t('transport.excel.fileLabel')}
              name="file"
              error={fileError}
              forId="transport-excel-file"
            >
              {(_id, a) => (
                <input
                  id="transport-excel-file"
                  {...a}
                  type="file"
                  accept=".xlsx"
                  onChange={(e) => void onFile(e.target.files?.[0])}
                />
              )}
            </Field>
            <Field label={t('transport.excel.mode')}>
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
                      const checked = await run(() => importDepartures(matrix, next, true), '');
                      if (checked) setReport(checked.value);
                    }
                  }}
                >
                  <option value="replace">{t('transport.excel.modeReplace')}</option>
                  <option value="add">{t('transport.excel.modeAdd')}</option>
                </select>
              )}
            </Field>
            <button
              className={styles.btn}
              type="button"
              aria-describedby="transport-apply-hint"
              aria-disabled={
                busy || !matrix || !report?.ok || (listFailed && mode === 'replace') || undefined
              }
              onClick={() => {
                if (!matrix || !report?.ok || (listFailed && mode === 'replace')) return;
                start();
              }}
            >
              {t('transport.excel.apply')}
            </button>
          </div>
          <p id="transport-apply-hint" className="sr-only">
            {t('transport.excel.applyHint')}
          </p>
          <Feedback error={error} message={message} />
          {result ? (
            <p role="status" tabIndex={-1} ref={resultRef} className={styles.status}>
              {tf('transport.excel.result', {
                departures: result.departures,
                removed: result.removed,
              })}
            </p>
          ) : null}
          {report ? <ReportView report={report} /> : null}
          {confirming && report ? (
            <ConfirmDialog
              title={t('transport.excel.replaceTitle')}
              text={tf('transport.excel.replaceText', {
                removed: report.removed,
                marked: report.removedMarked,
                changes: report.removedChanges,
                routes: report.removedRoutes.join(', ') || t('common.dash'),
                departures: report.departures,
              })}
              confirmLabel={t('transport.excel.replaceConfirm')}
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

function ReportView({ report }: { report: TransportImportReport }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!report.ok) list.current?.focus();
  }, [report]);
  if (!report.ok) {
    return (
      <>
        <p role="alert" className={styles.error}>
          {tf('transport.excel.errorsFound', { n: report.errors.length })}
        </p>
        <div
          ref={list}
          tabIndex={-1}
          role="region"
          aria-label={t('transport.excel.reportCaption')}
          className={styles.tableWrap}
        >
          <table className={styles.table}>
            <caption className="sr-only">{t('transport.excel.reportCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('transport.excel.colRow')}</th>
                <th scope="col">{t('transport.excel.colColumn')}</th>
                <th scope="col">{t('transport.excel.colProblem')}</th>
              </tr>
            </thead>
            <tbody>
              {report.errors.map((e, i) => (
                <tr key={i}>
                  <td data-label={t('transport.excel.colRow')}>
                    {e.row === 0 ? t('common.dash') : e.row}
                  </td>
                  <td data-label={t('transport.excel.colColumn')}>{columnOf(e.key)}</td>
                  <td data-label={t('transport.excel.colProblem')}>{codeOf(e.code)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {report.truncated ? <p className={styles.hint}>{t('transport.excel.truncated')}</p> : null}
      </>
    );
  }
  return (
    <p role="status" className={styles.status}>
      {tf('transport.excel.checked', {
        departures: report.departures,
        routes: report.routes,
        newRoutes: report.newRoutes.length,
        updatedRoutes: report.updatedRoutes,
        stops: report.stops,
        newStops: report.newStops.length,
        removed: report.removed,
        updated: report.updatedDepartures,
        updatedMarked: report.updatedMarked,
        dups: report.duplicates,
      })}
    </p>
  );
}

const COLUMNS = new Set([
  'route',
  'stop',
  'platform',
  'days',
  'date',
  'time',
  'arrival',
  'status',
  'delay',
  'note',
  'carrier',
  'kind',
  'destination',
]);
/** The Ukrainian name of a column of the template; an own field (`x_…`) keeps its key. */
function columnOf(key: string | null): string {
  if (key === null) return t('common.dash');
  return COLUMNS.has(key)
    ? t(`transport.excel.columns.${key}` as 'transport.excel.columns.route')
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
  'bad_days',
  'days_or_date',
  'delay_status',
  'delay_required',
  'route_conflict',
  'date_too_old',
  'duplicate_slot',
  'route_other_branch',
  'stop_other_branch',
]);
function codeOf(c: string): string {
  return t(
    (CODES.has(c)
      ? `transport.excel.codes.${c}`
      : 'transport.excel.codes.other') as 'transport.excel.codes.other',
  );
}
