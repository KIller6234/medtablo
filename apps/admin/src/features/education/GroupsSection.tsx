import { useState, type FormEvent } from 'react';
import { createGroup, deleteGroup, renameGroup, type EduGroup } from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from './Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from './parts.js';

export function GroupsSection({
  groups,
  canEdit,
  onChanged,
}: {
  groups: EduGroup[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<EduGroup | null>(null);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => createGroup(name))) {
      setName('');
      onChanged();
    }
  };
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const id = editing.id;
    if (await run(() => renameGroup(id, editing.name))) {
      setEditing(null);
      onChanged();
      // The edit form is gone: the focus goes back to the button that opened it.
      setTimeout(() => document.getElementById(`edu-rename-${id}`)?.focus(), 0);
    }
  };
  return (
    <Card title={t('education.groups.title')} hint={t('education.groups.hint')}>
      {canEdit ? (
        <form className={styles.form} onSubmit={add}>
          <Field label={t('education.groups.name')} name="name" error={fieldError}>
            {(id, a) => (
              <input
                id={id}
                {...a}
                value={name}
                maxLength={40}
                required
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('education.groups.add')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {groups.length === 0 ? (
        <EmptyState title={t('education.groups.empty')} text={t('education.groups.emptyText')} />
      ) : (
        <TableWrap label={t('education.groups.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('education.groups.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('education.groups.name')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id}>
                  <td data-label={t('education.groups.name')}>
                    {editing?.id === g.id ? (
                      <form className={styles.row} onSubmit={rename}>
                        <input
                          aria-label={t('education.groups.name')}
                          value={editing.name}
                          maxLength={40}
                          required
                          autoFocus
                          aria-invalid={fieldError?.name === 'name' ? true : undefined}
                          onChange={(e) => setEditing({ id: g.id, name: e.target.value })}
                        />
                        <button
                          className={styles.btn}
                          type="submit"
                          aria-disabled={busy || undefined}
                        >
                          {t('education.settings.save')}
                        </button>
                        <button
                          className={styles.ghost}
                          type="button"
                          onClick={() => {
                            setEditing(null);
                            setTimeout(
                              () => document.getElementById(`edu-rename-${g.id}`)?.focus(),
                              0,
                            );
                          }}
                        >
                          {t('common.cancel')}
                        </button>
                      </form>
                    ) : (
                      g.name
                    )}
                  </td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <div className={styles.row}>
                        <button
                          id={`edu-rename-${g.id}`}
                          className={styles.ghost}
                          type="button"
                          aria-label={tf('education.groups.renameLabel', { name: g.name })}
                          onClick={() => setEditing({ id: g.id, name: g.name })}
                        >
                          {t('education.groups.rename')}
                        </button>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('education.groups.removeLabel', { name: g.name })}
                          onClick={() => setRemoving(g)}
                        >
                          {t('education.groups.remove')}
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
      {editing && fieldError?.name === 'name' ? (
        <p role="alert" className={styles.error}>
          {fieldError.message}
        </p>
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={tf('education.groups.confirmTitle', { name: removing.name })}
          text={t('education.groups.confirmText')}
          confirmLabel={t('education.groups.confirm')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (await run(() => deleteGroup(removing.id), t('education.deleted'))) {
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
