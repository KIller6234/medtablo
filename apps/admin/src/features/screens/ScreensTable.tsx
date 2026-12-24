import { useId } from 'react';
import type { Floor, Screen, ScreenGroup } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { screensText } from '../floors/labels.js';
import schedule from '../schedule/Schedule.module.css';
import { ScreenEditRow, type EditFailure, type EditValues } from './ScreenEditRow.js';
import { ScreenRow } from './ScreenRow.js';
import { sortScreens } from './labels.js';
import styles from './Screens.module.css';

interface Props {
  items: Screen[];
  floors: Floor[] | undefined;
  groups: ScreenGroup[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  /** `false` for an account limited to branches (КК-6). */
  allFloors: boolean;
  nowIso: string;
  canEdit: boolean;
  canUnpair: boolean;
  editingId: string | null;
  /** A request is running: row buttons stay focusable but do nothing. */
  busy: boolean;
  onEdit: (s: Screen) => void;
  onUnpair: (s: Screen) => void;
  onDelete: (s: Screen) => void;
  onSave: (s: Screen, v: EditValues) => Promise<EditFailure | null>;
  onCancelEdit: (s: Screen) => void;
}

/** The table of screens: offline first, then never connected, then online. */
export function ScreensTable(p: Props) {
  const captionId = useId();
  const colSpan = p.canEdit ? 7 : 6;
  return (
    <div
      className={`${schedule.scroll} ${styles.scroll}`}
      role="region"
      aria-labelledby={captionId}
      tabIndex={0}
      data-region
    >
      <table className={`${schedule.table} ${styles.table}`} lang="uk">
        <caption id={captionId} className="sr-only">
          {tf('screens.tableLabel', { count: screensText(p.items.length) })}
        </caption>
        <thead>
          <tr>
            <th scope="col">{t('screens.colName')}</th>
            <th scope="col">{t('screens.colFloor')}</th>
            <th scope="col">{t('screens.colTemplate')}</th>
            <th scope="col">{t('screens.colStatus')}</th>
            <th scope="col">{t('screens.colMode')}</th>
            <th scope="col">{t('screens.colVersion')}</th>
            {p.canEdit ? <th scope="col">{t('screens.colActions')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {sortScreens(p.items).map((s) =>
            p.editingId === s.id ? (
              <ScreenEditRow
                key={s.id}
                screen={s}
                floors={p.floors ?? []}
                allFloors={p.allFloors}
                colSpan={colSpan}
                onSubmit={(v) => p.onSave(s, v)}
                onCancel={() => p.onCancelEdit(s)}
              />
            ) : (
              <ScreenRow
                key={s.id}
                screen={s}
                floors={p.floors}
                group={p.groups.find((g) => g.id === s.groupId)?.name}
                selection={
                  p.canEdit
                    ? { checked: p.selected.has(s.id), onToggle: () => p.onToggle(s.id) }
                    : null
                }
                nowIso={p.nowIso}
                actions={
                  p.canEdit
                    ? {
                        locked: p.editingId !== null,
                        canUnpair: p.canUnpair,
                        busy: p.busy,
                        onEdit: () => p.onEdit(s),
                        onUnpair: () => p.onUnpair(s),
                        onDelete: () => p.onDelete(s),
                      }
                    : null
                }
              />
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}
