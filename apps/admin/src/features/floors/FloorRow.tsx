import type { Floor } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { shelterChangedText } from './labels.js';
import { Pencil, Trash } from '../schedule/Icons.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Floors.module.css';

export interface RowActions {
  /** Another row is being edited: every action is unavailable. */
  locked: boolean;
  /** A request is running: actions stay focusable (aria-disabled) so focus is not lost. */
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

/** null `actions` = read-only (viewer): no actions cell at all. */
export function FloorRow({ floor, actions: a }: { floor: Floor; actions: RowActions | null }) {
  const guard = (fn: () => void) => () => {
    if (a && !a.busy) fn();
  };
  const busy = a?.busy ? true : undefined;
  const changed = shelterChangedText(floor.shelterChanged ?? null);
  return (
    <tr>
      <th scope="row" className={styles.numberCell} data-label={t('floors.colNumber')}>
        <span className="sr-only">{t('floors.floorWord')} </span>
        {floor.number}
      </th>
      <td data-label={t('floors.colName')}>
        {floor.name || (
          <>
            <span aria-hidden="true">{t('common.dash')}</span>
            <span className="sr-only">{t('floors.notSet')}</span>
          </>
        )}
      </td>
      <td data-label={t('floors.colShelter')} className={styles.shelterCell}>
        <div>
          {floor.shelter ? (
            floor.shelter
          ) : floor.screens > 0 ? (
            <span className={styles.missing}>
              {tf('floors.shelterEmptyWarn', { n: floor.screens })}
            </span>
          ) : (
            <span className={styles.missing}>{t('floors.shelterMissing')}</span>
          )}
        </div>
        {changed ? <div className={styles.changed}>{changed}</div> : null}
      </td>
      <td data-label={t('floors.colDoctors')} className={styles.countCell}>
        {floor.doctors}
      </td>
      <td data-label={t('floors.colScreens')} className={styles.countCell}>
        {floor.screens}
      </td>
      {a ? (
        <td className={schedule.actionsCell}>
          <div className={schedule.actions}>
            <button
              type="button"
              className={schedule.icon}
              data-edit-floor={floor.id}
              aria-label={tf('floors.edit', { n: floor.number })}
              title={t('floors.editShort')}
              disabled={a.locked}
              aria-disabled={busy}
              onClick={guard(a.onEdit)}
            >
              <Pencil />
              <span className={schedule.btnText}>{t('floors.editShort')}</span>
            </button>
            <button
              type="button"
              className={`${schedule.icon} ${schedule.dangerIcon}`}
              data-delete-floor={floor.id}
              aria-label={tf('floors.remove', { n: floor.number })}
              title={t('floors.removeShort')}
              disabled={a.locked}
              aria-disabled={busy}
              onClick={guard(a.onDelete)}
            >
              <Trash />
              <span className={schedule.btnText}>{t('floors.removeShort')}</span>
            </button>
          </div>
        </td>
      ) : null}
    </tr>
  );
}
