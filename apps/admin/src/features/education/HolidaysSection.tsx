import { useEffect, useState, type FormEvent } from 'react';
import {
  createHoliday,
  deleteHoliday,
  listHolidays,
  type EduHoliday,
} from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from './Education.module.css';
import { Card, dateText, Feedback, Field, focusHeading, TableWrap, useRun } from './parts.js';

export interface HolidaysApi {
  list: () => Promise<EduHoliday[]>;
  create: (body: { dateFrom: string; dateTo: string; title: string }) => Promise<unknown>;
  remove: (id: string) => Promise<unknown>;
}
const EDU_HOLIDAYS: HolidaysApi = {
  list: listHolidays,
  create: createHoliday,
  remove: deleteHoliday,
};

/** The days off of a sector product: the education calls by default, another product passes its own (ADR 0052). */
export function HolidaysSection({
  canEdit,
  api = EDU_HOLIDAYS,
}: {
  canEdit: boolean;
  api?: HolidaysApi;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [items, setItems] = useState<EduHoliday[]>([]);
  const [removing, setRemoving] = useState<EduHoliday | null>(null);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({ dateFrom: '', dateTo: '', title: '' });
  useEffect(() => {
    let live = true;
    api.list().then(
      (r) => live && setItems(r),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [tick, api]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api.create(form))) {
      setForm({ dateFrom: '', dateTo: '', title: '' });
      setTick((n) => n + 1);
    }
  };
  return (
    <Card title={t('education.holidays.title')} hint={t('education.holidays.hint')}>
      {items.length === 0 ? (
        <EmptyState title={t('education.holidays.empty')} />
      ) : (
        <TableWrap label={t('education.holidays.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('education.holidays.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('education.holidays.from')}</th>
                <th scope="col">{t('education.holidays.to')}</th>
                <th scope="col">{t('education.holidays.name')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {items.map((h) => (
                <tr key={h.id}>
                  <td data-label={t('education.holidays.from')}>{dateText(h.dateFrom)}</td>
                  <td data-label={t('education.holidays.to')}>{dateText(h.dateTo)}</td>
                  <td data-label={t('education.holidays.name')}>{h.title}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <button
                        className={styles.danger}
                        type="button"
                        aria-label={tf('education.holidays.removeLabel', { title: h.title })}
                        onClick={() => setRemoving(h)}
                      >
                        {t('education.holidays.remove')}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {canEdit ? (
        <form className={styles.form} onSubmit={submit}>
          <Field label={t('education.holidays.from')} name="dateFrom" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                type="date"
                required
                value={form.dateFrom}
                onChange={(e) => setForm({ ...form, dateFrom: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('education.holidays.to')} name="dateTo" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                type="date"
                required
                value={form.dateTo}
                onChange={(e) => setForm({ ...form, dateTo: e.target.value })}
              />
            )}
          </Field>
          <Field label={t('education.holidays.name')} name="title" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                value={form.title}
                maxLength={80}
                required
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            )}
          </Field>
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('education.holidays.add')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {removing ? (
        <ConfirmDialog
          title={t('education.holidays.confirmTitle')}
          text={t('education.holidays.confirmText')}
          confirmLabel={t('education.holidays.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => api.remove(removing.id), t('education.deleted'))) {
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
