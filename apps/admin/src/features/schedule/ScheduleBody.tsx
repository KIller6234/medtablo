import type { Doctor, Floor } from '@medtablo/shared';
import { DoctorEditRow } from './DoctorEditRow.js';
import { DoctorRow } from './DoctorRow.js';
import type { ParsedForm } from './form.js';
import { NEW, type useScheduleActions } from './useScheduleActions.js';

type Actions = ReturnType<typeof useScheduleActions>;

interface Props {
  items: Doctor[];
  floors: Floor[];
  defaultFloorId: string;
  showFloorColumn: boolean;
  hasActions: boolean;
  canMove: boolean;
  /** The list is reloading: rows may be stale, so moving waits. */
  loading: boolean;
  colSpan: number;
  actions: Actions;
}

/** Rows of the doctors table: the doctor being edited (or the new one) is an edit panel. */
export function ScheduleBody({
  items,
  floors,
  defaultFloorId,
  showFloorColumn,
  hasActions,
  canMove,
  loading,
  colSpan,
  actions: a,
}: Props) {
  const floorById = new Map(floors.map((f) => [f.id, f]));
  const editor = (doctor: Doctor | undefined, focus: string) => (
    <DoctorEditRow
      key={doctor?.id ?? NEW}
      doctor={doctor}
      defaultFloorId={defaultFloorId}
      floors={floors}
      colSpan={colSpan}
      onSubmit={(parsed: Extract<ParsedForm, { ok: true }>) => a.save(doctor, parsed)}
      onCancel={() => a.closeEditor([focus])}
    />
  );

  return (
    <tbody>
      {a.editingId === NEW ? editor(undefined, '[data-add]') : null}
      {items.map((d, index) =>
        a.editingId === d.id ? (
          editor(d, `[data-edit="${d.id}"]`)
        ) : (
          <DoctorRow
            key={d.id}
            doctor={d}
            floor={d.floorId ? floorById.get(d.floorId) : undefined}
            showFloorColumn={showFloorColumn}
            actions={
              hasActions
                ? {
                    locked: a.editingId !== null,
                    busy: a.moving || loading,
                    canMove,
                    isFirst: index === 0,
                    isLast: index === items.length - 1,
                    onEdit: () => a.startEdit(d),
                    onDelete: () => a.askDelete(d),
                    onMove: (dir) => void a.move(index, dir),
                  }
                : null
            }
          />
        ),
      )}
    </tbody>
  );
}
