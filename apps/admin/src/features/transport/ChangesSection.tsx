import { useEffect, useState, type FormEvent } from 'react';
import { TRANSPORT_STATUSES } from '@medtablo/shared';
import {
  deleteChange,
  listChanges,
  listDepartures,
  saveChange,
  type TransportChange,
  type TransportDeparture,
  type TransportStatusValue,
} from '../../api/transport.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from '../education/parts.js';
import local from './Transport.module.css';
import { Dash, dayName, statusName, todayKyiv, whenText } from './parts.js';

export function ChangesSection({ canEdit }: { canEdit: boolean }) {
  const { busy, error, fieldError, message, run } = useRun();
  const [changes, setChanges] = useState<TransportChange[]>([]);
  const [departures, setDepartures] = useState<TransportDeparture[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [removing, setRemoving] = useState<TransportChange | null>(null);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({
    departureId: '',
    date: todayKyiv(),
    status: 'scheduled' as TransportStatusValue,
    delay: '',
    platform: '',
    time: '',
    note: '',
  });
  const reload = () => setTick((n) => n + 1);

  useEffect(() => {
    const ctl = new AbortController();
    Promise.all([listChanges(ctl.signal), listDepartures({}, ctl.signal)]).then(
      ([c, d]) => {
        setChanges(c.items);
        setTruncated(c.truncated || d.truncated);
        setDepartures(d.items);
        setLoadFailed(false);
      },
      (e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setLoadFailed(true);
      },
    );
    return () => ctl.abort();
  }, [tick]);

  const departureId = form.departureId || departures[0]?.id || '';
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const done = await run(
      () =>
        saveChange({
          departureId,
          date: form.date,
          status: form.status,
          delayMin:
            form.status === 'delayed' && form.delay.trim() !== '' ? Number(form.delay) : null,
          platform: form.platform,
          time: form.time,
          note: form.note,
        }),
      t('transport.changes.saved'),
    );
    if (done) {
      setForm({ ...form, status: 'scheduled', delay: '', platform: '', time: '', note: '' });
      reload();
    }
  };
  return (
    <Card title={t('transport.changes.title')} hint={t('transport.changes.hint')}>
      {loadFailed ? (
        <div role="alert" className={styles.error}>
          <p>{t('transport.changes.loadFailed')}</p>
          <button className={styles.ghost} type="button" onClick={reload}>
            {t('common.retry')}
          </button>
        </div>
      ) : null}
      {changes.length === 0 && loadFailed ? null : changes.length === 0 ? (
        <EmptyState title={t('transport.changes.empty')} text={t('transport.changes.emptyText')} />
      ) : (
        <TableWrap label={t('transport.changes.table')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('transport.changes.table')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('transport.changes.date')}</th>
                <th scope="col">{t('transport.changes.departure')}</th>
                <th scope="col">{t('transport.changes.status')}</th>
                <th scope="col">{t('transport.changes.platform')}</th>
                <th scope="col">{t('transport.changes.time')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => (
                <tr key={c.id}>
                  <td data-label={t('transport.changes.date')}>{dayName(c.date)}</td>
                  <td data-label={t('transport.changes.departure')}>
                    {c.routeName}, {c.stopName}, {c.departureTime}
                  </td>
                  <td data-label={t('transport.changes.status')}>
                    {c.status === 'scheduled' ? (
                      t('transport.changes.keep')
                    ) : (
                      <span className={c.status === 'cancelled' ? local.off : undefined}>
                        {c.status === 'delayed' && c.delayMin !== null
                          ? tf('transport.departures.delayed', { n: c.delayMin })
                          : statusName(c.status)}
                      </span>
                    )}
                  </td>
                  <td data-label={t('transport.changes.platform')}>{c.platform || <Dash />}</td>
                  <td data-label={t('transport.changes.time')}>{c.time || <Dash />}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <button
                        className={styles.danger}
                        type="button"
                        aria-label={tf('transport.changes.removeLabel', {
                          route: c.routeName,
                          date: dayName(c.date),
                        })}
                        onClick={() => setRemoving(c)}
                      >
                        {t('transport.changes.remove')}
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
        <p role="alert" className={styles.error}>
          {t('transport.changes.truncated')}
        </p>
      ) : null}
      {canEdit && departures.length === 0 ? (
        <p className={styles.hint}>{t('transport.changes.needDeparture')}</p>
      ) : null}
      {canEdit && departures.length > 0 ? (
        <form className={styles.form} onSubmit={add}>
          <Field label={t('transport.changes.departure')} name="departureId" error={fieldError}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={departureId}
                onChange={(e) => setForm({ ...form, departureId: e.target.value })}
              >
                {departures.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.routeName}, {d.stopName}, {d.time} ({whenText(d)})
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('transport.changes.date')} name="date" error={fieldError}>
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
          <Field label={t('transport.changes.status')} name="status" error={fieldError}>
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
                    {v === 'scheduled' ? t('transport.changes.keep') : statusName(v)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {form.status === 'delayed' ? (
            <Field label={t('transport.changes.delay')} name="delayMin" error={fieldError}>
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
                    onChange={(e) => setForm({ ...form, delay: e.target.value })}
                  />{' '}
                  <span aria-hidden="true">{t('transport.departures.min')}</span>
                </span>
              )}
            </Field>
          ) : null}
          <Field label={t('transport.changes.platform')} name="platform" error={fieldError}>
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
          <Field label={t('transport.changes.time')} name="time" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                type="time"
                value={form.time}
                onChange={(e) => setForm({ ...form, time: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('transport.changes.note')} name="note" error={fieldError}>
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
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('transport.changes.add')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {removing ? (
        <ConfirmDialog
          title={tf('transport.changes.confirmTitle', {
            route: removing.routeName,
            date: dayName(removing.date),
          })}
          text={t('transport.changes.confirmText')}
          confirmLabel={t('transport.changes.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteChange(removing.id), t('education.deleted'))) {
              setRemoving(null);
              reload();
              focusHeading();
            }
          }}
        />
      ) : null}
    </Card>
  );
}
