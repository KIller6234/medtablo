import type { ReactNode } from 'react';
import type { Doctor, Floor } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { DAY_KEYS } from './labels.js';
import { ArrowDown, ArrowUp, Pencil, Trash } from './Icons.js';
import styles from './Schedule.module.css';

export interface RowActions {
  /** Another row is being edited: every action is unavailable. */
  locked: boolean;
  /** A request is running: actions stay focusable (aria-disabled) so focus is not lost. */
  busy: boolean;
  canMove: boolean;
  isFirst: boolean;
  isLast: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onMove: (direction: 'up' | 'down') => void;
}

interface Props {
  doctor: Doctor;
  floor: Floor | undefined;
  showFloorColumn: boolean;
  /** null = read-only (viewer): no actions cell at all. */
  actions: RowActions | null;
}

/** "—" for the eye, a word for the screen reader. */
const empty = (sr: string): ReactNode => (
  <>
    <span aria-hidden="true">{t('common.dash')}</span>
    <span className="sr-only">{sr}</span>
  </>
);

function Actions({ doctor, a }: { doctor: Doctor; a: RowActions }) {
  const name = { name: doctor.name };
  const off = a.locked;
  const busy = a.busy ? true : undefined;
  const guard = (fn: () => void) => () => {
    if (!a.busy) fn();
  };
  return (
    <div className={styles.actions}>
      {a.canMove ? (
        <>
          <button
            type="button"
            className={styles.icon}
            data-move={`${doctor.id}:up`}
            aria-label={tf('schedule.moveUp', name)}
            title={t('schedule.moveUpShort')}
            disabled={off || a.isFirst}
            aria-disabled={busy}
            onClick={guard(() => a.onMove('up'))}
          >
            <ArrowUp />
            <span className={styles.btnText}>{t('schedule.moveUpShort')}</span>
          </button>
          <button
            type="button"
            className={styles.icon}
            data-move={`${doctor.id}:down`}
            aria-label={tf('schedule.moveDown', name)}
            title={t('schedule.moveDownShort')}
            disabled={off || a.isLast}
            aria-disabled={busy}
            onClick={guard(() => a.onMove('down'))}
          >
            <ArrowDown />
            <span className={styles.btnText}>{t('schedule.moveDownShort')}</span>
          </button>
        </>
      ) : null}
      <button
        type="button"
        className={styles.icon}
        data-edit={doctor.id}
        aria-label={tf('schedule.edit', name)}
        title={t('schedule.editShort')}
        disabled={off}
        aria-disabled={busy}
        onClick={guard(a.onEdit)}
      >
        <Pencil />
        <span className={styles.btnText}>{t('schedule.editShort')}</span>
      </button>
      <button
        type="button"
        className={`${styles.icon} ${styles.dangerIcon}`}
        aria-label={tf('schedule.remove', name)}
        title={t('schedule.removeShort')}
        disabled={off}
        aria-disabled={busy}
        onClick={guard(a.onDelete)}
      >
        <Trash />
        <span className={styles.btnText}>{t('schedule.removeShort')}</span>
      </button>
    </div>
  );
}

export function DoctorRow({ doctor, floor, showFloorColumn, actions }: Props) {
  return (
    <tr className={doctor.isOff ? styles.off : undefined}>
      {showFloorColumn ? (
        <td data-label={t('schedule.colFloor')} className={styles.floorCell}>
          {floor ? floor.number : empty(t('schedule.notSet'))}
        </td>
      ) : null}
      <td data-label={t('schedule.colSpec')}>{doctor.spec}</td>
      <th scope="row" className={styles.nameCell}>
        {doctor.name}
        {doctor.isOff ? <span className={styles.badge}>{t('schedule.noAppointments')}</span> : null}
      </th>
      <td data-label={t('schedule.colCabinet')} className={styles.cabinetCell}>
        {doctor.cabinet || empty(t('schedule.notSet'))}
      </td>
      {doctor.hours.map((h, i) => (
        <td key={i} data-label={t(DAY_KEYS[i] ?? DAY_KEYS[0]!)} className={styles.hoursCell}>
          {h || empty(t('schedule.noAppointmentsSr'))}
        </td>
      ))}
      <td data-label={t('schedule.colNote')} className={styles.noteCell}>
        {doctor.note}
      </td>
      {actions ? (
        <td className={styles.actionsCell}>
          <Actions doctor={doctor} a={actions} />
        </td>
      ) : null}
    </tr>
  );
}
