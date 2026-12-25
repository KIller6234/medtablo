import { useEffect, useState, type FormEvent } from 'react';
import {
  deleteSubstitution,
  listSubstitutions,
  saveSubstitution,
  type EduGroup,
  type EduSubstitution,
} from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from './Education.module.css';
import { Card, dateText, Feedback, Field, focusHeading, TableWrap, useRun } from './parts.js';

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export function SubstitutionsSection({
  groups,
  canEdit,
  mode = 'school',
}: {
  groups: EduGroup[];
  canEdit: boolean;
  mode?: 'school' | 'higher';
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [items, setItems] = useState<EduSubstitution[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [removing, setRemoving] = useState<EduSubstitution | null>(null);
  const [tick, setTick] = useState(0);
  const [form, setForm] = useState({
    groupId: '',
    date: today(),
    lessonNumber: 1,
    cancelled: false,
    subject: '',
    teacher: '',
    room: '',
    note: '',
  });
  useEffect(() => {
    let live = true;
    listSubstitutions(today()).then(
      (r) => {
        if (!live) return;
        setItems(r.items);
        setTruncated(r.truncated);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [tick]);
  const groupId = form.groupId || groups[0]?.id || '';
  const number = mode === 'higher' ? t('education.higher.number') : t('education.lessons.number');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => saveSubstitution({ ...form, groupId }))) setTick((n) => n + 1);
  };
  return (
    <Card
      title={t('education.substitutions.title')}
      hint={
        mode === 'higher'
          ? `${t('education.substitutions.hint')} ${t('education.higher.substitutionHint')}`
          : t('education.substitutions.hint')
      }
    >
      {items.length === 0 ? (
        <EmptyState title={t('education.substitutions.empty')} />
      ) : (
        <TableWrap label={t('education.substitutions.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('education.substitutions.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('education.substitutions.date')}</th>
                <th scope="col">{t('education.lessons.group')}</th>
                <th scope="col">{number}</th>
                <th scope="col">{t('education.lessons.subject')}</th>
                <th scope="col">{t('education.lessons.teacher')}</th>
                <th scope="col">{t('education.lessons.room')}</th>
                <th scope="col">{t('education.substitutions.note')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <td data-label={t('education.substitutions.date')}>{dateText(s.date)}</td>
                  <td data-label={t('education.lessons.group')}>{s.groupName}</td>
                  <td data-label={number}>{s.lessonNumber}</td>
                  <td data-label={t('education.lessons.subject')}>
                    {s.cancelled ? t('education.substitutions.cancelledText') : s.subject}
                  </td>
                  <td data-label={t('education.lessons.teacher')}>{s.teacher}</td>
                  <td data-label={t('education.lessons.room')}>{s.room}</td>
                  <td data-label={t('education.substitutions.note')}>{s.note}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <button
                        className={styles.danger}
                        type="button"
                        aria-label={tf(
                          mode === 'higher'
                            ? 'education.higher.substitutionRemoveLabel'
                            : 'education.substitutions.removeLabel',
                          {
                            group: s.groupName,
                            date: dateText(s.date),
                            n: s.lessonNumber,
                          },
                        )}
                        onClick={() => setRemoving(s)}
                      >
                        {t('education.substitutions.remove')}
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
          {t('education.substitutions.truncated')}
        </p>
      ) : null}
      {canEdit && groups.length === 0 ? (
        <p className={styles.hint}>{t('education.needGroup')}</p>
      ) : null}
      {canEdit && groups.length > 0 ? (
        <form className={styles.form} onSubmit={submit}>
          <Field label={t('education.lessons.group')}>
            {(id) => (
              <select
                id={id}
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
          <Field label={t('education.substitutions.date')} name="date" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                type="date"
                value={form.date}
                required
                onChange={(e) => setForm({ ...form, date: e.target.value })}
              />
            )}
          </Field>
          <Field label={number} name="lessonNumber" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                type="number"
                min={1}
                max={14}
                value={form.lessonNumber}
                onChange={(e) => setForm({ ...form, lessonNumber: Number(e.target.value) })}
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
          <Field label={t('education.substitutions.note')} name="note" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                value={form.note}
                maxLength={200}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
              />
            )}
          </Field>
          <label>
            <input
              type="checkbox"
              checked={form.cancelled}
              onChange={(e) => setForm({ ...form, cancelled: e.target.checked })}
            />{' '}
            {t('education.substitutions.cancelled')}
          </label>
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('education.substitutions.add')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {removing ? (
        <ConfirmDialog
          title={t('education.substitutions.confirmTitle')}
          text={t('education.substitutions.confirmText')}
          confirmLabel={t('education.substitutions.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteSubstitution(removing.id), t('education.deleted'))) {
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
