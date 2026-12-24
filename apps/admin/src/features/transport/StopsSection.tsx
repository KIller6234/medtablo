import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createStop, deleteStop, updateStop, type TransportStop } from '../../api/transport.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from '../education/parts.js';
import { Dash, numOrNull } from './parts.js';

interface Draft {
  name: string;
  platforms: string;
}

export function StopsSection({
  stops,
  canEdit,
  onChanged,
}: {
  stops: TransportStop[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [form, setForm] = useState<Draft>({ name: '', platforms: '' });
  const [editing, setEditing] = useState<(Draft & { id: string }) | null>(null);
  const editForm = useRef<HTMLFormElement>(null);
  const [removing, setRemoving] = useState<TransportStop | null>(null);

  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    editForm.current?.querySelector<HTMLElement>('input')?.focus();
    editForm.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editingId]);
  const body = (v: Draft) => ({ name: v.name, platforms: numOrNull(v.platforms) });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => createStop(body(form)))) {
      setForm({ name: '', platforms: '' });
      onChanged();
    }
  };
  const back = (id: string) =>
    setTimeout(() => document.getElementById(`transport-stop-edit-${id}`)?.focus(), 0);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const id = editing.id;
    if (await run(() => updateStop(id, body(editing)))) {
      setEditing(null);
      onChanged();
      back(id);
    }
  };
  const fields = (v: Draft, set: (v: Draft) => void) => (
    <>
      <Field label={t('transport.stops.name')} name="name" error={fieldError}>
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
      <Field label={t('transport.stops.platforms')} name="platforms" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            type="number"
            min={1}
            max={99}
            value={v.platforms}
            onChange={(e) => set({ ...v, platforms: e.target.value })}
          />
        )}
      </Field>
    </>
  );
  return (
    <Card title={t('transport.stops.title')} hint={t('transport.stops.hint')}>
      {canEdit && !editing ? (
        <form className={styles.form} onSubmit={add}>
          {fields(form, setForm)}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('transport.stops.add')}
          </button>
        </form>
      ) : null}
      {editing ? (
        <form
          ref={editForm}
          className={styles.form}
          onSubmit={save}
          aria-label={tf('transport.stops.editTitle', { name: editing.name })}
        >
          {fields(editing, (v) => setEditing({ id: editing.id, ...v }))}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('transport.stops.save')}
          </button>
          <button
            className={styles.ghost}
            type="button"
            onClick={() => {
              const id = editing.id;
              setEditing(null);
              back(id);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {stops.length === 0 ? (
        <EmptyState title={t('transport.stops.empty')} text={t('transport.stops.emptyText')} />
      ) : (
        <TableWrap label={t('transport.stops.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('transport.stops.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('transport.stops.name')}</th>
                <th scope="col">{t('transport.stops.places')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {stops.map((s) => (
                <tr key={s.id}>
                  <td data-label={t('transport.stops.name')}>{s.name}</td>
                  <td data-label={t('transport.stops.places')}>{s.platforms ?? <Dash />}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <div className={styles.row}>
                        <button
                          id={`transport-stop-edit-${s.id}`}
                          className={styles.ghost}
                          type="button"
                          aria-label={tf('transport.stops.editLabel', { name: s.name })}
                          onClick={() =>
                            setEditing({
                              id: s.id,
                              name: s.name,
                              platforms: s.platforms === null ? '' : String(s.platforms),
                            })
                          }
                        >
                          {t('transport.stops.edit')}
                        </button>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('transport.stops.removeLabel', { name: s.name })}
                          onClick={() => setRemoving(s)}
                        >
                          {t('transport.stops.remove')}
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
          title={tf('transport.stops.confirmTitle', { name: removing.name })}
          text={t('transport.stops.confirmText')}
          confirmLabel={t('transport.stops.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteStop(removing.id), t('education.deleted'))) {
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
