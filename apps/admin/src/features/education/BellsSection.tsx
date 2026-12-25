import { useState } from 'react';
import { saveBells, type EduBell } from '../../api/education.js';
import { t, tf } from '../../i18n/uk.js';
import styles from './Education.module.css';
import { Card, Feedback, TableWrap, focusHeading, useRun } from './parts.js';

export function BellsSection({
  bells,
  canEdit,
  onChanged,
}: {
  bells: EduBell[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, message, run } = useRun();
  const [rows, setRows] = useState<EduBell[]>(bells);
  const [orphans, setOrphans] = useState(0);
  const set = (i: number, patch: Partial<EduBell>) =>
    setRows((r) => r.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const add = () => {
    const last = rows[rows.length - 1];
    setRows([...rows, { number: (last?.number ?? 0) + 1, startTime: '', endTime: '' }]);
  };
  return (
    <Card title={t('education.bells.title')} hint={t('education.bells.hint')}>
      {rows.length === 0 ? <p className={styles.hint}>{t('education.bells.empty')}</p> : null}
      <TableWrap label={t('education.bells.title')}>
        <table className={styles.table}>
          <caption className="sr-only">{t('education.bells.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('education.bells.number')}</th>
              <th scope="col">{t('education.bells.start')}</th>
              <th scope="col">{t('education.bells.end')}</th>
              {canEdit ? (
                <th scope="col">
                  <span className="sr-only">{t('education.actions')}</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.map((b, i) => (
              <tr key={i}>
                <td data-label={t('education.bells.number')}>
                  <input
                    aria-label={t('education.bells.number')}
                    type="number"
                    min={1}
                    max={14}
                    value={b.number}
                    disabled={!canEdit}
                    onChange={(e) => set(i, { number: Number(e.target.value) })}
                  />
                </td>
                <td data-label={t('education.bells.start')}>
                  <input
                    aria-label={`${t('education.bells.start')} ${b.number}`}
                    type="time"
                    value={b.startTime}
                    disabled={!canEdit}
                    onChange={(e) => set(i, { startTime: e.target.value })}
                  />
                </td>
                <td data-label={t('education.bells.end')}>
                  <input
                    aria-label={`${t('education.bells.end')} ${b.number}`}
                    type="time"
                    value={b.endTime}
                    disabled={!canEdit}
                    onChange={(e) => set(i, { endTime: e.target.value })}
                  />
                </td>
                {canEdit ? (
                  <td data-label={t('education.actions')}>
                    <button
                      className={styles.danger}
                      type="button"
                      aria-label={tf('education.bells.remove', { n: b.number })}
                      onClick={() => {
                        setRows(rows.filter((_, j) => j !== i));
                        focusHeading();
                      }}
                    >
                      ×
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {canEdit ? (
        <div className={styles.row}>
          <button className={styles.ghost} type="button" onClick={add} disabled={rows.length >= 14}>
            {t('education.bells.add')}
          </button>
          <button
            className={styles.btn}
            type="button"
            aria-disabled={busy || undefined}
            onClick={async () => {
              const done = await run(() => saveBells(rows));
              if (done) {
                setOrphans(done.value.orphanLessons);
                onChanged();
              }
            }}
          >
            {t('education.bells.save')}
          </button>
        </div>
      ) : null}
      <Feedback error={error} message={message} />
      {orphans > 0 ? (
        <p role="status" className={styles.hint}>
          {tf('education.bells.orphans', { n: orphans })}
        </p>
      ) : null}
    </Card>
  );
}
