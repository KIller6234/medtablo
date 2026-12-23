import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createVenue, deleteVenue, updateVenue, type SportVenue } from '../../api/sport.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from '../education/parts.js';
import { numOrNull } from './parts.js';

export function VenuesSection({
  venues,
  canEdit,
  onChanged,
}: {
  venues: SportVenue[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [form, setForm] = useState({ name: '', capacity: '' });
  const [editing, setEditing] = useState<{ id: string; name: string; capacity: string } | null>(
    null,
  );
  const editForm = useRef<HTMLFormElement>(null);
  const [removing, setRemoving] = useState<SportVenue | null>(null);

  // The edit form opens above the table: the focus goes to its first field and the form is brought into view.
  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    editForm.current?.querySelector<HTMLElement>('input')?.focus();
    editForm.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editingId]);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => createVenue({ name: form.name, capacity: numOrNull(form.capacity) }))) {
      setForm({ name: '', capacity: '' });
      onChanged();
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const id = editing.id;
    if (
      await run(() =>
        updateVenue(id, { name: editing.name, capacity: numOrNull(editing.capacity) }),
      )
    ) {
      setEditing(null);
      onChanged();
      // The edit form is gone: the focus goes back to the button that opened it.
      setTimeout(() => document.getElementById(`sport-venue-edit-${id}`)?.focus(), 0);
    }
  };
  const fields = (
    v: { name: string; capacity: string },
    set: (v: { name: string; capacity: string }) => void,
  ) => (
    <>
      <Field label={t('sport.venues.name')} name="name" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={v.name}
            maxLength={60}
            required
            onChange={(e) => set({ ...v, name: e.target.value })}
          />
        )}
      </Field>
      <Field label={t('sport.venues.capacity')} name="capacity" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            type="number"
            min={1}
            max={10000}
            value={v.capacity}
            onChange={(e) => set({ ...v, capacity: e.target.value })}
          />
        )}
      </Field>
    </>
  );
  return (
    <Card title={t('sport.venues.title')} hint={t('sport.venues.hint')}>
      {canEdit && !editing ? (
        <form className={styles.form} onSubmit={add}>
          {fields(form, setForm)}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('sport.venues.add')}
          </button>
        </form>
      ) : null}
      {editing ? (
        <form
          ref={editForm}
          className={styles.form}
          onSubmit={save}
          aria-label={tf('sport.venues.editTitle', { name: editing.name })}
        >
          {fields(editing, (v) => setEditing({ id: editing.id, ...v }))}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('sport.venues.save')}
          </button>
          <button
            className={styles.ghost}
            type="button"
            onClick={() => {
              const id = editing.id;
              setEditing(null);
              setTimeout(() => document.getElementById(`sport-venue-edit-${id}`)?.focus(), 0);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {venues.length === 0 ? (
        <EmptyState title={t('sport.venues.empty')} text={t('sport.venues.emptyText')} />
      ) : (
        <TableWrap label={t('sport.venues.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('sport.venues.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('sport.venues.name')}</th>
                <th scope="col">{t('sport.venues.places')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {venues.map((v) => (
                <tr key={v.id}>
                  <td data-label={t('sport.venues.name')}>{v.name}</td>
                  <td data-label={t('sport.venues.places')}>{v.capacity ?? t('common.dash')}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <div className={styles.row}>
                        <button
                          id={`sport-venue-edit-${v.id}`}
                          className={styles.ghost}
                          type="button"
                          aria-label={tf('sport.venues.editLabel', { name: v.name })}
                          onClick={() =>
                            setEditing({
                              id: v.id,
                              name: v.name,
                              capacity: v.capacity === null ? '' : String(v.capacity),
                            })
                          }
                        >
                          {t('sport.venues.edit')}
                        </button>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('sport.venues.removeLabel', { name: v.name })}
                          onClick={() => setRemoving(v)}
                        >
                          {t('sport.venues.remove')}
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {removing ? (
        <ConfirmDialog
          title={tf('sport.venues.confirmTitle', { name: removing.name })}
          text={t('sport.venues.confirmText')}
          confirmLabel={t('sport.venues.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteVenue(removing.id), t('education.deleted'))) {
              setRemoving(null);
              onChanged();
              focusHeading();
            }
          }}
        />
      ) : null}
    </Card>
  );
}
