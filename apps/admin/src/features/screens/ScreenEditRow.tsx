import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { SCREEN_LIMITS, type Floor, type Screen } from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';
import { useAccess } from '../access/AccessProvider.js';
import { EditField, fieldAria } from '../schedule/EditField.js';
import schedule from '../schedule/Schedule.module.css';
import { floorLabel } from './labels.js';
import { nameError } from './pairErrors.js';
import styles from './Screens.module.css';
import {
  isOffered,
  isSector,
  SECTORS,
  targetOf,
  TEMPLATE_LABEL,
  templateOf,
  type ScreenTemplate,
} from './templates.js';
import { TARGET_ALL, TARGET_NONE, TemplateFields } from './TemplateFields.js';
import { useTemplateTargets } from './useTemplateTargets.js';

export interface EditFailure {
  message: string;
  field?: 'name' | 'floor' | 'template' | 'target';
}
export interface EditValues {
  name: string;
  floorId: string | null;
  template: ScreenTemplate;
  /** `TARGET_ALL`, an id, or `TARGET_NONE` for a template without a target. */
  target: string;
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

/** Name, floor and board template of one screen, in a panel that replaces the row (like the schedule and floors). */
export function ScreenEditRow({ screen, floors, allFloors, colSpan, onSubmit, onCancel }: Props) {
  const [name, setName] = useState(screen.name);
  const [floorId, setFloorId] = useState(screen.floorId ?? '');
  const access = useAccess();
  const current = templateOf(screen);
  const currentTarget = isSector(current) ? (targetOf(screen, current) ?? TARGET_ALL) : TARGET_NONE;
  const [template, setTemplate] = useState<ScreenTemplate>(current);
  const [target, setTarget] = useState(currentTarget);
  const offered = (tpl: ScreenTemplate) => isOffered(tpl, access);
  // The product of the screen's own template may be closed: the template stays as it is (no new write of it).
  const closedCurrent = template === current && !offered(current);
  // A template of a product without access can be previewed, never saved.
  const refused = !offered(template) && template !== current;
  const needsTarget = isSector(template) && !closedCurrent && !refused;
  const { targets, retry } = useTemplateTargets(template, needsTarget);
  const incomplete = needsTarget && (target === TARGET_NONE || targets.status !== 'ready');
  const blocked = refused || incomplete;
  const targetWhat = isSector(template) ? t(SECTORS[template].pick) : '';
  const [errors, setErrors] = useState<{
    name?: string;
    floor?: string;
    template?: string;
    target?: string;
  }>({});
  const [general, setGeneral] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const focusInvalid = useRef(false);
  const base = useId();
  const whyId = `${base}why`;
  const nameId = `${base}name`;
  // One status region that is in the page before its text changes (a region added together with its text is not read).
  const [announce, setAnnounce] = useState('');
  const loadedCount = targets.status === 'ready' ? targets.items.length : null;
  const floorFieldId = `${base}floor`;

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, []);
  useEffect(() => {
    if (!focusInvalid.current) return;
    focusInvalid.current = false;
    const bad = panel.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    // A list that is not there has a disabled select: the box with the status and the retry takes the focus.
    const field =
      bad && !(bad as HTMLSelectElement).disabled
        ? bad
        : panel.current?.querySelector<HTMLElement>('[data-recover]');
    field?.focus();
  }, [errors]);
  useEffect(() => {
    if (loadedCount !== null && needsTarget)
      setAnnounce(tf('screens.tpl.announceLoaded', { n: loadedCount }));
  }, [loadedCount, needsTarget]);

  async function submit() {
    if (saving) return;
    const problem = nameError(name);
    setGeneral(null);
    if (problem) {
      focusInvalid.current = true;
      return setErrors({ name: problem });
    }
    if (blocked) {
      // Not a silent no-op: the reason goes on the field that has to change, and the focus goes there.
      focusInvalid.current = true;
      if (refused) return setErrors({ template: t('screens.tpl.lockedError') });
      return setErrors({
        target:
          targets.status === 'ready'
            ? tf('screens.tpl.needTarget', { what: targetWhat })
            : t('screens.tpl.listNotReady'),
      });
    }
    setErrors({});
    setSaving(true);
    const failure = await onSubmit({ name, floorId: floorId || null, template, target });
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
          <p role="status" className="sr-only">
            {announce}
          </p>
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
          <TemplateFields
            baseId={base}
            screenName={screen.name}
            template={template}
            target={target}
            current={current}
            offered={offered}
            allowAll={allFloors}
            targets={targets}
            onRetry={retry}
            whyId={whyId}
            onTemplate={(tpl) => {
              const name = t(TEMPLATE_LABEL[tpl]);
              setAnnounce(
                tpl === current && isSector(current)
                  ? t('screens.tpl.announceRestored')
                  : isSector(tpl) && offered(tpl)
                    ? tf('screens.tpl.announceChosenTarget', {
                        name,
                        what: t(SECTORS[tpl].pick),
                      })
                    : tf('screens.tpl.announceChosen', { name }),
              );
              setTemplate(tpl);
              // The target of another template means nothing here, and "all" must be a conscious choice.
              setTarget(tpl === current ? currentTarget : TARGET_NONE);
              setErrors((e) => ({ ...e, template: undefined, target: undefined }));
            }}
            onTarget={(v) => {
              setTarget(v);
              setErrors((e) => ({ ...e, target: undefined }));
            }}
            errors={errors}
            disabled={saving}
          />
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
                aria-disabled={saving || blocked || undefined}
                aria-describedby={blocked ? whyId : undefined}
                data-save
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
