import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { SCREEN_LIMITS, type Floor, type Screen } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { EditField, fieldAria } from '../schedule/EditField.js';
import schedule from '../schedule/Schedule.module.css';
import { floorLabel } from './labels.js';
import { nameError } from './pairErrors.js';
import styles from './Screens.module.css';

export interface EditFailure {
  message: string;
  field?: 'name' | 'floor';
}
export interface EditValues {
  name: string;
  floorId: string | null;
}

interface Props {
  screen: Screen;
  floors: Floor[];
  allFloors: boolean;
  colSpan: number;
  /** Resolves with a failure, or null on success (the parent then unmounts the panel). */
  onSubmit: (v: EditValues) => Promise<EditFailure | null>;
  onCancel: () => void;
}

/** Name and floor of one screen, in a panel that replaces the row (like the schedule and floors). */
export function ScreenEditRow({ screen, floors, allFloors, colSpan, onSubmit, onCancel }: Props) {
  const [name, setName] = useState(screen.name);
  const [floorId, setFloorId] = useState(screen.floorId ?? '');
  const [errors, setErrors] = useState<{ name?: string; floor?: string }>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const focusInvalid = useRef(false);
  const base = useId();
  const nameId = `${base}name`;
  const floorFieldId = `${base}floor`;

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, []);
  useEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    panel.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  async function submit() {
    if (saving) return;
    const problem = nameError(name);
    setGeneral(null);
    if (problem) {
      focusInvalid.current = true;
      return setErrors({ name: problem });
    }
    setErrors({});
    setSaving(true);
    const failure = await onSubmit({ name, floorId: floorId || null });
    if (!failure) return;
    setSaving(false);
    if (failure.field) {
      focusInvalid.current = true;
      setErrors({ [failure.field]: failure.message });
    } else {
      setGeneral(failure.message);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!saving) onCancel();
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <tr className={schedule.editRow} onKeyDown={onKeyDown}>
      <td colSpan={colSpan}>
        <div
          ref={panel}
          role="group"
          aria-label={tf('screens.editing', { name: screen.name })}
          className={schedule.editPanel}
        >
          <div className={styles.editGrid}>
            <EditField id={nameId} label={t('screens.fieldName')} error={errors.name}>
              <input
                id={nameId}
                data-first
                aria-label={tf('screens.fieldNameOf', { name: screen.name })}
                value={name}
                maxLength={SCREEN_LIMITS.nameMax}
                autoComplete="off"
                onChange={(e) => setName(e.target.value)}
                {...fieldAria(nameId, errors.name)}
              />
            </EditField>
            <EditField id={floorFieldId} label={t('screens.fieldFloor')} error={errors.floor}>
              <select
                id={floorFieldId}
                aria-label={tf('screens.fieldFloorOf', { name: screen.name })}
                value={floorId}
                onChange={(e) => setFloorId(e.target.value)}
                {...fieldAria(floorFieldId, errors.floor)}
              >
                {floors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {floorLabel(f)}
                  </option>
                ))}
                {allFloors ? <option value="">{t('screens.allFloors')}</option> : null}
              </select>
            </EditField>
          </div>
          <div className={schedule.editFooter}>
            <span className={schedule.hint}>{t('screens.editHint')}</span>
            {general ? (
              <p role="alert" className={schedule.error}>
                {general}
              </p>
            ) : null}
            <div className={schedule.editButtons}>
              <button
                type="button"
                className={schedule.primary}
                aria-disabled={saving || undefined}
                onClick={() => void submit()}
              >
                {saving ? t('screens.saving') : t('screens.save')}
              </button>
              <button
                type="button"
                className={schedule.btn}
                aria-disabled={saving || undefined}
                onClick={() => {
                  if (!saving) onCancel();
                }}
              >
                {t('screens.cancel')}
              </button>
            </div>
          </div>
        </div>
      </td>
    </tr>
  );
}
