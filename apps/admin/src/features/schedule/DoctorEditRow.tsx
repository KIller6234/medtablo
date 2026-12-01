import type { Doctor, Floor } from '@medtablo/shared';
import { DOCTOR_LIMITS } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { EditField, fieldAria } from './EditField.js';
import { DAY_KEYS, floorOptionLabel } from './labels.js';
import type { ParsedForm } from './form.js';
import { useDoctorEditForm } from './useDoctorEditForm.js';
import styles from './Schedule.module.css';

interface Props {
  /** Existing doctor, or undefined for a new one. */
  doctor: Doctor | undefined;
  defaultFloorId: string;
  floors: Floor[];
  /** Number of table columns: the panel spans all of them. */
  colSpan: number;
  onSubmit: (parsed: Extract<ParsedForm, { ok: true }>) => Promise<string | null>;
  onCancel: () => void;
}

/**
 * Edit panel that replaces the row (one cell over the whole table): the same layout for a new and
 * an existing doctor, independent of the column widths, so nothing needs a horizontal scroll.
 */
export function DoctorEditRow({
  doctor,
  defaultFloorId,
  floors,
  colSpan,
  onSubmit,
  onCancel,
}: Props) {
  const f = useDoctorEditForm({ doctor, defaultFloorId, onSubmit, onCancel });
  // Screen-reader name of a control: "Кабінет: <ПІБ>" for an existing doctor (starts with the
  // visible label).
  const nameOf = (label: string) =>
    doctor ? tf('schedule.fieldOf', { field: label, name: doctor.name }) : label;
  const text = (key: 'spec' | 'name' | 'cabinet' | 'note', label: string, first = false) => (
    <EditField id={f.fieldId(key)} label={label} error={f.errors[key]} className={styles[key]}>
      <input
        id={f.fieldId(key)}
        aria-label={nameOf(label)}
        value={f.form[key]}
        maxLength={DOCTOR_LIMITS[key]}
        onChange={(e) => f.set(key, e.target.value)}
        {...(first ? { 'data-first': true } : {})}
        {...fieldAria(f.fieldId(key), f.errors[key])}
      />
    </EditField>
  );

  return (
    <tr className={styles.editRow} onKeyDown={f.onKeyDown}>
      <td colSpan={colSpan} className={styles.editCell}>
        <div
          ref={f.panelRef}
          role="group"
          aria-label={
            doctor ? tf('schedule.editing', { name: doctor.name }) : t('schedule.editingNew')
          }
          className={styles.editPanel}
        >
          <div className={styles.editGrid}>
            <EditField
              id={f.fieldId('floorId')}
              label={t('schedule.rowFloor')}
              error={f.errors.floorId}
              className={styles.floor}
            >
              <select
                id={f.fieldId('floorId')}
                aria-label={nameOf(t('schedule.rowFloor'))}
                value={f.form.floorId}
                onChange={(e) => f.set('floorId', e.target.value)}
                {...fieldAria(f.fieldId('floorId'), f.errors.floorId)}
              >
                {floors.map((fl) => (
                  <option key={fl.id} value={fl.id}>
                    {floorOptionLabel(fl, false)}
                  </option>
                ))}
              </select>
            </EditField>
            {text('spec', t('schedule.colSpec'), true)}
            {text('name', t('schedule.colName'))}
            {text('cabinet', t('schedule.colCabinet'))}
            <div className={styles.hoursGrid}>
              {DAY_KEYS.map((key, i) => {
                const id = f.fieldId(`hours.${i}`);
                const err = f.errors[`hours.${i}`];
                return (
                  <EditField key={key} id={id} label={t(key)} error={err}>
                    <input
                      id={id}
                      aria-label={nameOf(tf('schedule.dayHours', { day: t(key) }))}
                      placeholder={t('schedule.placeholderHours')}
                      value={f.form.hours[i] ?? ''}
                      maxLength={DOCTOR_LIMITS.hours}
                      onChange={(e) => f.setHours(i, e.target.value)}
                      {...fieldAria(id, err)}
                    />
                  </EditField>
                );
              })}
            </div>
            {text('note', t('schedule.colNote'))}
          </div>
          <div className={styles.editFooter}>
            <label className={styles.offLabel}>
              <input
                type="checkbox"
                checked={f.form.isOff}
                onChange={(e) => f.set('isOff', e.target.checked)}
              />
              {t('schedule.noAppointments')}
            </label>
            <span className={styles.hint}>{t('schedule.editHint')}</span>
            {f.messages.length ? (
              <p role="alert" className={styles.error}>
                {f.messages.join('. ')}
              </p>
            ) : null}
            <div className={styles.editButtons}>
              <button
                type="button"
                className={styles.primary}
                aria-disabled={f.saving || undefined}
                onClick={() => void f.submit()}
              >
                {f.saving ? t('schedule.saving') : t('schedule.save')}
              </button>
              <button
                type="button"
                className={styles.btn}
                aria-disabled={f.saving || undefined}
                onClick={() => {
                  if (!f.saving) onCancel();
                }}
              >
                {t('schedule.cancel')}
              </button>
            </div>
          </div>
        </div>
      </td>
    </tr>
  );
}
