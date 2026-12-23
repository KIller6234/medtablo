import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createSection, deleteSection, updateSection, type SportSection } from '../../api/sport.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from '../education/parts.js';
import sport from './Sport.module.css';
import { numOrNull, sectionAge } from './parts.js';

interface Draft {
  name: string;
  ageMin: string;
  ageMax: string;
  level: string;
}
const BLANK: Draft = { name: '', ageMin: '', ageMax: '', level: '' };
const body = (d: Draft) => ({
  name: d.name,
  ageMin: numOrNull(d.ageMin),
  ageMax: numOrNull(d.ageMax),
  level: d.level,
});

export function SectionsSection({
  sections,
  canEdit,
  onChanged,
}: {
  sections: SportSection[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [form, setForm] = useState<Draft>(BLANK);
  const [editing, setEditing] = useState<(Draft & { id: string }) | null>(null);
  const editForm = useRef<HTMLFormElement>(null);
  const [removing, setRemoving] = useState<SportSection | null>(null);

  // The edit form opens above the table: the focus goes to its first field and the form is brought into view.
  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    editForm.current?.querySelector<HTMLElement>('input')?.focus();
    editForm.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editingId]);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => createSection(body(form)))) {
      setForm(BLANK);
      onChanged();
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const id = editing.id;
    if (await run(() => updateSection(id, body(editing)))) {
      setEditing(null);
      onChanged();
      setTimeout(() => document.getElementById(`sport-section-edit-${id}`)?.focus(), 0);
    }
  };
  const fields = (d: Draft, set: (d: Draft) => void) => (
    <>
      <Field label={t('sport.sections.name')} name="name" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={d.name}
            maxLength={60}
            required
            onChange={(e) => set({ ...d, name: e.target.value })}
          />
        )}
      </Field>
      <div className={sport.ageRow}>
        <Field label={t('sport.sections.ageMin')} name="ageMin" error={fieldError}>
          {(id, a) => (
            <input
              id={id}
              {...a}
              type="number"
              min={0}
              max={99}
              value={d.ageMin}
              onChange={(e) => set({ ...d, ageMin: e.target.value })}
            />
          )}
        </Field>
        <Field label={t('sport.sections.ageMax')} name="ageMax" error={fieldError}>
          {(id, a) => (
            <input
              id={id}
              {...a}
              type="number"
              min={0}
              max={99}
              value={d.ageMax}
              onChange={(e) => set({ ...d, ageMax: e.target.value })}
            />
          )}
        </Field>
      </div>
      <Field label={t('sport.sections.level')} name="level" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={d.level}
            maxLength={40}
            onChange={(e) => set({ ...d, level: e.target.value })}
          />
        )}
      </Field>
    </>
  );
  return (
    <Card title={t('sport.sections.title')} hint={t('sport.sections.hint')}>
      {canEdit && !editing ? (
        <form className={styles.form} onSubmit={add}>
          {fields(form, setForm)}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('sport.sections.add')}
          </button>
        </form>
      ) : null}
      {editing ? (
        <form
          ref={editForm}
          className={styles.form}
          onSubmit={save}
          aria-label={tf('sport.sections.editTitle', { name: editing.name })}
        >
          {fields(editing, (d) => setEditing({ id: editing.id, ...d }))}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('sport.sections.save')}
          </button>
          <button
            className={styles.ghost}
            type="button"
            onClick={() => {
              const id = editing.id;
              setEditing(null);
              setTimeout(() => document.getElementById(`sport-section-edit-${id}`)?.focus(), 0);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {sections.length === 0 ? (
        <EmptyState title={t('sport.sections.empty')} text={t('sport.sections.emptyText')} />
      ) : (
        <TableWrap label={t('sport.sections.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('sport.sections.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('sport.sections.name')}</th>
                <th scope="col">{t('sport.sections.age')}</th>
                <th scope="col">{t('sport.sections.level')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {sections.map((s) => (
                <tr key={s.id}>
                  <td data-label={t('sport.sections.name')}>{s.name}</td>
                  <td data-label={t('sport.sections.age')}>{sectionAge(s)}</td>
                  <td data-label={t('sport.sections.level')}>{s.level || t('common.dash')}</td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <div className={styles.row}>
                        <button
                          id={`sport-section-edit-${s.id}`}
                          className={styles.ghost}
                          type="button"
                          aria-label={tf('sport.sections.editLabel', { name: s.name })}
                          onClick={() =>
                            setEditing({
                              id: s.id,
                              name: s.name,
                              ageMin: s.ageMin === null ? '' : String(s.ageMin),
                              ageMax: s.ageMax === null ? '' : String(s.ageMax),
                              level: s.level,
                            })
                          }
                        >
                          {t('sport.sections.edit')}
                        </button>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('sport.sections.removeLabel', { name: s.name })}
                          onClick={() => setRemoving(s)}
                        >
                          {t('sport.sections.remove')}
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
          title={tf('sport.sections.confirmTitle', { name: removing.name })}
          text={t('sport.sections.confirmText')}
          confirmLabel={t('sport.sections.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteSection(removing.id), t('education.deleted'))) {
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
