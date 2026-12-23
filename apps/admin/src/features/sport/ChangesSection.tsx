import { useEffect, useState, type FormEvent } from 'react';
import {
  deleteChange,
  listChanges,
  listSessions,
  saveChange,
  type SportChange,
  type SportSession,
  type SportVenue,
} from '../../api/sport.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import {
  Card,
  dateText,
  Feedback,
  Field,
  focusHeading,
  TableWrap,
  useRun,
} from '../education/parts.js';
import { weekdayName } from './parts.js';

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const BLANK = {
  sessionId: '',
  date: today(),
  cancelled: false,
  venueId: '',
  coach: '',
  startTime: '',
  endTime: '',
  note: '',
};

export function ChangesSection({ venues, canEdit }: { venues: SportVenue[]; canEdit: boolean }) {
  const { busy, error, fieldError, message, run } = useRun();
  const [items, setItems] = useState<SportChange[]>([]);
  const [sessions, setSessions] = useState<SportSession[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [removing, setRemoving] = useState<SportChange | null>(null);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState(BLANK);

  useEffect(() => {
    let live = true;
    listChanges(today()).then(
      (r) => {
        if (!live) return;
        setItems(r.items);
        setTruncated(r.truncated);
        setLoadFailed(false);
      },
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [tick]);
  useEffect(() => {
    let live = true;
    listSessions({}).then(
      (r) => live && setSessions(r.items),
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);

  const sessionId = form.sessionId || sessions[0]?.id || '';
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const done = await run(() =>
      saveChange({
        sessionId,
        date: form.date,
        cancelled: form.cancelled,
        venueId: form.cancelled || !form.venueId ? null : form.venueId,
        coach: form.cancelled ? '' : form.coach,
        startTime: form.cancelled ? '' : form.startTime,
        endTime: form.cancelled ? '' : form.endTime,
        note: form.note,
      }),
    );
    if (done) setTick((n) => n + 1);
  };
  const what = (c: SportChange): string => {
    if (c.cancelled) return t('sport.changes.cancelledText');
    const parts: string[] = [];
    if (c.venueName) parts.push(`${t('sport.changes.newVenue')}: ${c.venueName}`);
    if (c.coach) parts.push(`${t('sport.changes.newCoach')}: ${c.coach}`);
    if (c.startTime && c.endTime) parts.push(`${c.startTime}–${c.endTime}`);
    return parts.join('; ') || t('common.dash');
  };
  const sessionLabel = (s: SportSession) =>
    `${s.sectionName}, ${weekdayName(s.weekday)} ${s.startTime}–${s.endTime}, ${s.venueName}`;

  return (
    <Card title={t('sport.changes.title')} hint={t('sport.changes.hint')}>
      {loadFailed ? (
        <div role="alert" className={styles.error}>
          <p>{t('sport.changes.loadFailed')}</p>
          <button className={styles.ghost} type="button" onClick={() => setTick((n) => n + 1)}>
            {t('common.retry')}
          </button>
        </div>
      ) : null}
      {items.length === 0 && loadFailed ? null : items.length === 0 ? (
        <EmptyState title={t('sport.changes.empty')} />
      ) : (
        <TableWrap label={t('sport.changes.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('sport.changes.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('sport.changes.date')}</th>
                <th scope="col">{t('sport.changes.session')}</th>
                <th scope="col">{t('sport.changes.what')}</th>
                <th scope="col">{t('sport.changes.note')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id}>
                  <td data-label={t('sport.changes.date')}>{dateText(c.date)}</td>
                  <td data-label={t('sport.changes.session')}>
                    {c.sectionName}, {c.sessionStartTime}–{c.sessionEndTime}, {c.sessionVenueName}
                  </td>
                  <td data-label={t('sport.changes.what')}>{what(c)}</td>
                  <td data-label={t('sport.changes.note')}>{c.note}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <button
                        className={styles.danger}
                        type="button"
                        aria-label={tf('sport.changes.removeLabel', {
                          section: c.sectionName,
                          date: dateText(c.date),
                        })}
                        onClick={() => setRemoving(c)}
                      >
                        {t('sport.changes.remove')}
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
          {t('sport.changes.truncated')}
        </p>
      ) : null}
      {canEdit && sessions.length === 0 ? (
        <p className={styles.hint}>{t('sport.changes.noSessions')}</p>
      ) : null}
      {canEdit && sessions.length > 0 ? (
        <form className={styles.form} onSubmit={submit}>
          <Field label={t('sport.changes.session')} name="sessionId" error={fieldError}>
            {(id, a) => (
              <select
                id={id}
                {...a}
                value={sessionId}
                onChange={(e) => setForm({ ...form, sessionId: e.target.value })}
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {sessionLabel(s)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t('sport.changes.date')} name="date" error={fieldError}>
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
          <p className={styles.hint}>{t('sport.changes.dateHint')}</p>
          <label>
            <input
              type="checkbox"
              checked={form.cancelled}
              onChange={(e) => setForm({ ...form, cancelled: e.target.checked })}
            />{' '}
            {t('sport.changes.cancelled')}
          </label>
          {form.cancelled ? null : (
            <>
              <Field label={t('sport.changes.newVenue')} name="venueId" error={fieldError}>
                {(id, a) => (
                  <select
                    id={id}
                    {...a}
                    value={form.venueId}
                    onChange={(e) => setForm({ ...form, venueId: e.target.value })}
                  >
                    <option value="">{t('sport.changes.sameVenue')}</option>
                    {venues.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label={t('sport.changes.newCoach')} name="coach" error={fieldError}>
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
              <Field label={t('sport.changes.newStart')} name="startTime" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    value={form.startTime}
                    onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                  />
                )}
              </Field>
              <Field label={t('sport.changes.newEnd')} name="endTime" error={fieldError}>
                {(id, a) => (
                  <input
                    id={id}
                    {...a}
                    type="time"
                    value={form.endTime}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                  />
                )}
              </Field>
            </>
          )}
          <Field label={t('sport.changes.note')} name="note" error={fieldError}>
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
            {t('sport.changes.add')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {removing ? (
        <ConfirmDialog
          title={t('sport.changes.confirmTitle')}
          text={t('sport.changes.confirmText')}
          confirmLabel={t('sport.changes.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteChange(removing.id), t('education.deleted'))) {
              setRemoving(null);
              setTick((n) => n + 1);
              focusHeading();
            }
          }}
        />
      ) : null}
    </Card>
  );
}
