import { useId } from 'react';
import type { Doctor, Floor } from '@medtablo/shared';
import { t } from '../../i18n/uk.js';
import { DAY_KEYS } from './labels.js';
import { ScheduleBody } from './ScheduleBody.js';
import type { useScheduleActions } from './useScheduleActions.js';
import styles from './Schedule.module.css';

interface Props {
  items: Doctor[];
  floors: Floor[];
  defaultFloorId: string;
  showFloorColumn: boolean;
  hasActions: boolean;
  canMove: boolean;
  loading: boolean;
  actions: ReturnType<typeof useScheduleActions>;
}

/** Fixed layout: column widths are the same for viewing and editing, so nothing jumps. */
export function ScheduleTable(props: Props) {
  const captionId = useId();
  const { showFloorColumn, hasActions } = props;
  const colSpan = (showFloorColumn ? 1 : 0) + 3 + DAY_KEYS.length + 1 + (hasActions ? 1 : 0);
  return (
    <div
      className={styles.scroll}
      role="region"
      aria-labelledby={captionId}
      tabIndex={0}
      data-region
    >
      <table className={styles.table} lang="uk">
        <caption id={captionId} className="sr-only">
          {t('schedule.tableLabel')}
        </caption>
        <colgroup>
          {showFloorColumn ? <col className={styles.colFloor} /> : null}
          <col className={styles.colSpec} />
          <col className={styles.colName} />
          <col className={styles.colCabinet} />
          {DAY_KEYS.map((k) => (
            <col key={k} className={styles.colHours} />
          ))}
          <col className={styles.colNote} />
          {hasActions ? (
            <col className={props.canMove ? styles.colActionsWide : styles.colActions} />
          ) : null}
        </colgroup>
        <thead>
          <tr>
            {showFloorColumn ? <th scope="col">{t('schedule.colFloor')}</th> : null}
            <th scope="col">{t('schedule.colSpec')}</th>
            <th scope="col">{t('schedule.colName')}</th>
            <th scope="col">{t('schedule.colCabinet')}</th>
            {DAY_KEYS.map((k) => (
              <th key={k} scope="col">
                {t(k)}
              </th>
            ))}
            <th scope="col">{t('schedule.colNote')}</th>
            {hasActions ? <th scope="col">{t('schedule.colActions')}</th> : null}
          </tr>
        </thead>
        <ScheduleBody {...props} colSpan={colSpan} />
      </table>
    </div>
  );
}
