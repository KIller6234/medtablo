import type { Floor, Screen } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { Pencil, Trash } from '../schedule/Icons.js';
import { Unlink } from './UnlinkIcon.js';
import schedule from '../schedule/Schedule.module.css';
import { floorText, formatSeen, modeLabel, seenJustNow, versionText } from './labels.js';
import { StatusBadge } from './StatusBadge.js';
import styles from './Screens.module.css';
import { TEMPLATE_LABEL, templateOf } from './templates.js';

export interface RowActions {
  /** Another row is being edited. */
  locked: boolean;
  /** A request is running: actions stay focusable (aria-disabled) so focus is not lost. */
  busy: boolean;
  /** Administrator or owner only. */
  canUnpair: boolean;
  onEdit: () => void;
  onUnpair: () => void;
  onDelete: () => void;
}

interface Props {
  screen: Screen;
  floors: Floor[] | undefined;
  /** Name of the screen's group, if it is in one. */
  group: string | undefined;
  /** null = no selection (viewer). */
  selection: { checked: boolean; onToggle: () => void } | null;
  nowIso: string;
  /** null = read-only (viewer): no actions cell. */
  actions: RowActions | null;
}

export function ScreenRow({ screen: s, floors, group, selection, nowIso, actions: a }: Props) {
  const guard = (fn: () => void) => () => {
    if (a && !a.busy) fn();
  };
  const busy = a?.busy ? true : undefined;
  return (
    <tr>
      <th
        scope="row"
        className={`${schedule.nameCell} ${styles.nameCell}`}
        data-label={t('screens.colName')}
      >
        {selection ? (
          <label className={styles.pick}>
            <input
              type="checkbox"
              aria-label={tf('screens.select', { name: s.name })}
              checked={selection.checked}
              onChange={selection.onToggle}
            />
            {s.name}
          </label>
        ) : (
          s.name
        )}
        {group ? <span className={styles.seen}>{tf('screens.group', { name: group })}</span> : null}
      </th>
      <td data-label={t('screens.colFloor')}>
        <div className={styles.statusBox}>
          {floorText(s.floorId, floors)}
          {s.floorId === null ? (
            <span className={styles.seen}>{t('screens.allFloorsHint')}</span>
          ) : null}
        </div>
      </td>
      <td data-label={t('screens.colTemplate')}>{t(TEMPLATE_LABEL[templateOf(s)])}</td>
      <td data-label={t('screens.colStatus')}>
        <div className={styles.statusBox}>
          <StatusBadge screen={s} nowIso={nowIso} />
          {!s.paired ? <span className={styles.seen}>{t('screens.unpairedHint')}</span> : null}
          {s.paired && s.lastSeenAt && s.status === 'online' && !seenJustNow(s, nowIso) ? (
            <span className={styles.seen}>
              {tf('screens.lastSeen', { time: formatSeen(s.lastSeenAt, nowIso) })}
            </span>
          ) : null}
        </div>
      </td>
      <td data-label={t('screens.colMode')}>{s.mode ? modeLabel(s.mode) : t('common.dash')}</td>
      <td data-label={t('screens.colVersion')}>{versionText(s)}</td>
      {a ? (
        <td className={schedule.actionsCell}>
          <div className={schedule.actions}>
            <button
              type="button"
              className={schedule.icon}
              data-edit-screen={s.id}
              aria-label={tf('screens.edit', { name: s.name })}
              title={t('screens.editTitle')}
              disabled={a.locked}
              aria-disabled={busy}
              onClick={guard(a.onEdit)}
            >
              <Pencil />
              <span className={schedule.btnText}>{t('screens.editShort')}</span>
            </button>
            {s.paired && a.canUnpair ? (
              <button
                type="button"
                className={schedule.icon}
                data-unpair-screen={s.id}
                aria-label={tf('screens.unpair', { name: s.name })}
                title={t('screens.unpairShort')}
                disabled={a.locked}
                aria-disabled={busy}
                onClick={guard(a.onUnpair)}
              >
                <Unlink />
                <span className={schedule.btnText}>{t('screens.unpairShort')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={`${schedule.icon} ${schedule.dangerIcon}`}
              data-delete-screen={s.id}
              aria-label={tf('screens.remove', { name: s.name })}
              title={t('screens.removeShort')}
              disabled={a.locked}
              aria-disabled={busy}
              onClick={guard(a.onDelete)}
            >
              <Trash />
              <span className={schedule.btnText}>{t('screens.removeShort')}</span>
            </button>
          </div>
        </td>
      ) : null}
    </tr>
  );
}
