import { FLOOR_LIMITS, type Floor } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { shelterChangedText } from './labels.js';
import { EditField, fieldAria } from '../schedule/EditField.js';
import schedule from '../schedule/Schedule.module.css';
import type { ParsedForm } from './form.js';
import { useFloorEditForm, type SaveFailure } from './useFloorEditForm.js';
import styles from './Floors.module.css';

interface Props {
  /** Existing floor, or undefined for a new one. */
  floor: Floor | undefined;
  colSpan: number;
  onSubmit: (parsed: Extract<ParsedForm, { ok: true }>) => Promise<SaveFailure | null>;
  onCancel: () => void;
}

/** Edit panel that replaces the row (one cell over the whole table); same layout for new and existing. */
export function FloorEditRow({ floor, colSpan, onSubmit, onCancel }: Props) {
  const f = useFloorEditForm({ floor, onSubmit, onCancel });
  const nameOf = (label: string) =>
    floor ? tf('floors.fieldOf', { field: label, n: floor.number }) : label;
  const shelterId = f.fieldId('shelter');
  const hintId = `${shelterId}-hint`;
  const shelterErr = f.errors.shelter;
  const numberId = f.fieldId('number');
  const numberHintId = `${numberId}-hint`;
  const numberErr = f.errors.number;
  const changed = shelterChangedText(floor?.shelterChanged ?? null);
  const emptyWarn = floor && floor.screens > 0 && floor.shelter === '';
  const changedId = `${shelterId}-changed`;
  const warnId = `${shelterId}-warn`;
  const shelterHints = [hintId, changed ? changedId : '', emptyWarn ? warnId : '']
    .filter(Boolean)
    .join(' ');
  const describedBy = (id: string, hint: string, err: string | undefined) =>
    err ? { 'aria-describedby': `${hint} ${id}-err` } : { 'aria-describedby': hint };

  return (
    <tr className={schedule.editRow} onKeyDown={f.onKeyDown}>
      <td colSpan={colSpan}>
        <div
          ref={f.panelRef}
          role="group"
          aria-label={floor ? tf('floors.editing', { n: floor.number }) : t('floors.editingNew')}
          className={schedule.editPanel}
        >
          <div className={styles.editGrid}>
            <EditField
              id={numberId}
              label={t('floors.colNumber')}
              error={numberErr}
              className={styles.fNumber}
            >
              <input
                id={numberId}
                aria-label={nameOf(t('floors.fieldNumber'))}
                inputMode="numeric"
                autoComplete="off"
                value={f.form.number}
                maxLength={4}
                data-first
                onChange={(e) => f.set('number', e.target.value)}
                {...fieldAria(numberId, numberErr)}
                {...describedBy(numberId, numberHintId, numberErr)}
              />
              <span id={numberHintId} className={schedule.hint}>
                {t('floors.numberHint')}
              </span>
            </EditField>
            <EditField
              id={f.fieldId('name')}
              label={t('floors.colName')}
              error={f.errors.name}
              className={styles.fName}
            >
              <input
                id={f.fieldId('name')}
                aria-label={nameOf(t('floors.fieldName'))}
                value={f.form.name}
                maxLength={FLOOR_LIMITS.name}
                onChange={(e) => f.set('name', e.target.value)}
                {...fieldAria(f.fieldId('name'), f.errors.name)}
              />
            </EditField>
            <EditField
              id={shelterId}
              label={t('floors.colShelter')}
              error={shelterErr}
              className={styles.fShelter}
            >
              <textarea
                id={shelterId}
                aria-label={nameOf(t('floors.fieldShelter'))}
                rows={4}
                value={f.form.shelter}
                maxLength={FLOOR_LIMITS.shelter}
                onChange={(e) => f.set('shelter', e.target.value)}
                {...fieldAria(shelterId, shelterErr)}
                {...describedBy(shelterId, shelterHints, shelterErr)}
              />
              <span className={styles.shelterMeta}>
                <span className={schedule.hint}>
                  {tf('floors.shelterCounter', {
                    n: f.form.shelter.length,
                    max: FLOOR_LIMITS.shelter,
                  })}
                </span>
                <span id={hintId} className={schedule.hint}>
                  {t('floors.shelterHint')}
                </span>
                {changed ? (
                  <span id={changedId} className={schedule.hint}>
                    {changed}
                  </span>
                ) : null}
                {emptyWarn ? (
                  <span id={warnId} className={styles.missingEdit}>
                    {tf('floors.shelterEmptyWarn', { n: floor.screens })}
                  </span>
                ) : null}
                <span role="status" className="sr-only">
                  {f.form.shelter.length >= FLOOR_LIMITS.shelter
                    ? tf('floors.shelterLimit', { max: FLOOR_LIMITS.shelter })
                    : ''}
                </span>
              </span>
            </EditField>
          </div>
          <div className={schedule.editFooter}>
            <span className={schedule.hint}>{t('floors.editHint')}</span>
            {f.messages.length ? (
              <p role="alert" className={schedule.error}>
                {f.messages.join('. ')}
              </p>
            ) : null}
            <div className={schedule.editButtons}>
              <button
                type="button"
                className={schedule.primary}
                aria-disabled={f.saving || undefined}
                onClick={() => void f.submit()}
              >
                {f.saving ? t('floors.saving') : t('floors.save')}
              </button>
              <button
                type="button"
                className={schedule.btn}
                aria-disabled={f.saving || undefined}
                onClick={() => {
                  if (!f.saving) onCancel();
                }}
              >
                {t('floors.cancel')}
              </button>
            </div>
          </div>
        </div>
      </td>
    </tr>
  );
}
