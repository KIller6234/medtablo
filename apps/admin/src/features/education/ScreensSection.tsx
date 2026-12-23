import { useEffect, useState } from 'react';
import { listScreens } from '../../api/screens.js';
import { bindScreen, type EduGroup } from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from './Education.module.css';
import { Card, Feedback, TableWrap, useRun } from './parts.js';

interface Row {
  id: string;
  name: string;
  template: 'medical' | 'education';
  eduGroupId: string | null;
}

export function ScreensSection({ groups, canEdit }: { groups: EduGroup[]; canEdit: boolean }) {
  const { busy, error, message, run } = useRun();
  const [rows, setRows] = useState<Row[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    let live = true;
    listScreens().then(
      (r) =>
        live &&
        setRows(
          r.items.map((s) => ({
            id: s.id,
            name: s.name,
            template: s.template === 'education' ? 'education' : 'medical',
            eduGroupId: s.eduGroupId ?? null,
          })),
        ),
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  const set = (id: string, patch: Partial<Row>) =>
    setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  return (
    <Card title={t('education.screens.title')} hint={t('education.screens.hint')}>
      {loadFailed ? (
        <p role="alert" className={styles.error}>
          {t('education.screens.loadFailed')}
        </p>
      ) : null}
      {rows.length === 0 && !loadFailed ? (
        <EmptyState title={t('education.screens.empty')} />
      ) : rows.length === 0 ? null : (
        <TableWrap label={t('education.screens.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('education.screens.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('education.screens.screen')}</th>
                <th scope="col">{t('education.screens.board')}</th>
                <th scope="col">{t('education.screens.group')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td data-label={t('education.screens.screen')}>{r.name}</td>
                  <td data-label={t('education.screens.board')}>
                    <select
                      aria-label={`${t('education.screens.board')}: ${r.name}`}
                      value={r.template}
                      disabled={!canEdit}
                      onChange={(e) =>
                        set(r.id, { template: e.target.value as Row['template'], eduGroupId: null })
                      }
                    >
                      <option value="medical">{t('education.screens.medical')}</option>
                      <option value="education">{t('education.screens.education')}</option>
                    </select>
                  </td>
                  <td data-label={t('education.screens.group')}>
                    <select
                      aria-label={`${t('education.screens.group')}: ${r.name}`}
                      value={r.eduGroupId ?? ''}
                      disabled={!canEdit || r.template !== 'education'}
                      onChange={(e) => set(r.id, { eduGroupId: e.target.value || null })}
                    >
                      <option value="">{t('education.screens.all')}</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <button
                        className={styles.btn}
                        type="button"
                        aria-disabled={busy || undefined}
                        onClick={() =>
                          void run(
                            () =>
                              bindScreen(r.id, {
                                template: r.template,
                                eduGroupId: r.template === 'education' ? r.eduGroupId : null,
                              }),
                            tf('education.screens.saved', { name: r.name }),
                          )
                        }
                      >
                        {t('education.screens.save')}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <Feedback error={error} message={message} />
    </Card>
  );
}
