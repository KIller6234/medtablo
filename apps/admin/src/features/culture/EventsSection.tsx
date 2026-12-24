import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AGE_PRESETS } from '@medtablo/shared';
import { createEvent, deleteEvent, updateEvent, type CultureEvent } from '../../api/culture.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from '../education/parts.js';
import culture from './Culture.module.css';
import { Dash, numOrNull } from './parts.js';

interface Draft {
  title: string;
  kind: string;
  ageLimit: string;
  durationMin: string;
  description: string;
}
const BLANK: Draft = { title: '', kind: '', ageLimit: '', durationMin: '', description: '' };
const body = (d: Draft) => ({
  title: d.title,
  kind: d.kind,
  ageLimit: d.ageLimit,
  durationMin: numOrNull(d.durationMin),
  description: d.description,
});

export function EventsSection({
  events,
  canEdit,
  onChanged,
}: {
  events: CultureEvent[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [form, setForm] = useState<Draft>(BLANK);
  const [editing, setEditing] = useState<(Draft & { id: string }) | null>(null);
  const editForm = useRef<HTMLFormElement>(null);
  const [removing, setRemoving] = useState<CultureEvent | null>(null);

  // The edit form opens above the table: the focus goes to its first field and the form is brought into view.
  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    editForm.current?.querySelector<HTMLElement>('input')?.focus();
    editForm.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editingId]);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => createEvent(body(form)))) {
      setForm(BLANK);
      onChanged();
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const id = editing.id;
    if (await run(() => updateEvent(id, body(editing)))) {
      setEditing(null);
      onChanged();
      setTimeout(() => document.getElementById(`culture-event-edit-${id}`)?.focus(), 0);
    }
  };
  const fields = (d: Draft, set: (d: Draft) => void, prefix: string) => (
    <>
      <Field label={t('culture.events.title2')} name="title" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={d.title}
            maxLength={100}
            required
            onChange={(e) => set({ ...d, title: e.target.value })}
          />
        )}
      </Field>
      <Field label={t('culture.events.kind')} name="kind" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={d.kind}
            maxLength={40}
            onChange={(e) => set({ ...d, kind: e.target.value })}
          />
        )}
      </Field>
      <div className={culture.row2}>
        <Field label={t('culture.events.age')} name="ageLimit" error={fieldError}>
          {(id, a) => (
            <>
              <input
                id={id}
                {...a}
                list={`${prefix}-ages`}
                value={d.ageLimit}
                maxLength={20}
                aria-describedby={[a['aria-describedby'], `${prefix}-age-hint`]
                  .filter(Boolean)
                  .join(' ')}
                onChange={(e) => set({ ...d, ageLimit: e.target.value })}
              />
              <datalist id={`${prefix}-ages`}>
                {AGE_PRESETS.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
              <span id={`${prefix}-age-hint`} className={styles.hint}>
                {t('culture.events.ageHint')}
              </span>
            </>
          )}
        </Field>
        <Field label={t('culture.events.duration')} name="durationMin" error={fieldError}>
          {(id, a) => (
            <input
              id={id}
              {...a}
              type="number"
              min={1}
              max={1440}
              value={d.durationMin}
              onChange={(e) => set({ ...d, durationMin: e.target.value })}
            />
          )}
        </Field>
      </div>
      <Field label={t('culture.events.description')} name="description" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={d.description}
            maxLength={160}
            onChange={(e) => set({ ...d, description: e.target.value })}
          />
        )}
      </Field>
    </>
  );
  return (
    <Card title={t('culture.events.title')} hint={t('culture.events.hint')}>
      {canEdit && !editing ? (
        <form className={styles.form} onSubmit={add}>
          {fields(form, setForm, 'culture-new')}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('culture.events.add')}
          </button>
        </form>
      ) : null}
      {editing ? (
        <form
          ref={editForm}
          className={styles.form}
          onSubmit={save}
          aria-label={tf('culture.events.editTitle', { name: editing.title })}
        >
          {fields(editing, (d) => setEditing({ id: editing.id, ...d }), 'culture-edit')}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('culture.events.save')}
          </button>
          <button
            className={styles.ghost}
            type="button"
            onClick={() => {
              const id = editing.id;
              setEditing(null);
              setTimeout(() => document.getElementById(`culture-event-edit-${id}`)?.focus(), 0);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {events.length === 0 ? (
        <EmptyState title={t('culture.events.empty')} text={t('culture.events.emptyText')} />
      ) : (
        <TableWrap label={t('culture.events.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('culture.events.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('culture.events.title2')}</th>
                <th scope="col">{t('culture.events.kind')}</th>
                <th scope="col">{t('culture.events.age')}</th>
                <th scope="col">{t('culture.events.duration')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td data-label={t('culture.events.title2')}>{e.title}</td>
                  <td data-label={t('culture.events.kind')}>{e.kind || <Dash />}</td>
                  <td data-label={t('culture.events.age')}>{e.ageLimit || <Dash />}</td>
                  <td data-label={t('culture.events.duration')}>{e.durationMin ?? <Dash />}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <div className={styles.row}>
                        <button
                          id={`culture-event-edit-${e.id}`}
                          className={styles.ghost}
                          type="button"
                          aria-label={tf('culture.events.editLabel', { name: e.title })}
                          onClick={() =>
                            setEditing({
                              id: e.id,
                              title: e.title,
                              kind: e.kind,
                              ageLimit: e.ageLimit,
                              durationMin: e.durationMin === null ? '' : String(e.durationMin),
                              description: e.description,
                            })
                          }
                        >
                          {t('culture.events.edit')}
                        </button>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('culture.events.removeLabel', { name: e.title })}
                          onClick={() => setRemoving(e)}
                        >
                          {t('culture.events.remove')}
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
          title={tf('culture.events.confirmTitle', { name: removing.title })}
          text={t('culture.events.confirmText')}
          confirmLabel={t('culture.events.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteEvent(removing.id), t('education.deleted'))) {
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
