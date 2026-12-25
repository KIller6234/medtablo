// "Вигляд табло" of one screen (ADR 0055): the template, the target it needs (group, hall or stop) and a link that
// shows the template on demo data. Controlled by ScreenEditRow, which owns the values and decides about saving.
import { PREVIEW_TEMPLATES, type ThemeId } from '@medtablo/shared';
import { useEffect, useRef, useState } from 'react';
import { previewUrl } from '../../lib/previewUrl.js';
import { t, tf } from '../../i18n/uk.js';
import { EditField, fieldAria } from '../schedule/EditField.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Screens.module.css';
import {
  isSector,
  SECTORS,
  TEMPLATE_LABEL,
  type ScreenTemplate,
  TARGET_CORPS,
  type TargetOption,
} from './templates.js';
import type { Targets } from './useTemplateTargets.js';

/** The value of the target select: nothing chosen yet, "all", or an id. */
export const TARGET_NONE = '';
export const TARGET_ALL = '__all';

const THEMES: readonly {
  id: ThemeId;
  label: 'appearance.themeBlue' | 'appearance.themeGreen' | 'appearance.themeContrast';
}[] = [
  { id: 'blue', label: 'appearance.themeBlue' },
  { id: 'green', label: 'appearance.themeGreen' },
  { id: 'contrast', label: 'appearance.themeContrast' },
];

interface Props {
  baseId: string;
  screenName: string;
  template: ScreenTemplate;
  target: string;
  /** The template the screen has now (its product may be closed). */
  current: ScreenTemplate;
  offered: (tpl: ScreenTemplate) => boolean;
  /** "All groups/halls/stops" is offered (false for an account limited to branches). */
  allowAll: boolean;
  targets: Targets;
  onRetry: () => void;
  /** Id of the paragraph that says why the template cannot be saved (Save points at it, ScreenEditRow). */
  whyId: string;
  onTemplate: (tpl: ScreenTemplate) => void;
  onTarget: (value: string) => void;
  errors: { template?: string | undefined; target?: string | undefined };
  disabled: boolean;
}

export function TemplateFields(p: Props) {
  const templateId = `${p.baseId}tpl`;
  const targetId = `${p.baseId}target`;
  const previewHintId = `${p.baseId}previewhint`;
  const [theme, setTheme] = useState<ThemeId>('blue');
  const [lang, setLang] = useState<'' | 'uk' | 'en'>('');
  const closedCurrent = p.template === p.current && !p.offered(p.current);
  const locked = !p.offered(p.template) && !closedCurrent;
  const sector = isSector(p.template) ? SECTORS[p.template] : null;
  const open = PREVIEW_TEMPLATES.filter(p.offered);
  // A template of a closed product stays in the list as the current value, among those that are view-only.
  const view = PREVIEW_TEMPLATES.filter((tpl) => !p.offered(tpl));
  const option = (tpl: ScreenTemplate, viewOnly: boolean) => (
    <option key={tpl} value={tpl}>
      {!viewOnly
        ? t(TEMPLATE_LABEL[tpl])
        : tf(tpl === p.current ? 'screens.tpl.optionClosedCurrent' : 'screens.tpl.optionViewOnly', {
            label: t(TEMPLATE_LABEL[tpl]),
          })}
    </option>
  );
  const items: TargetOption[] = p.targets.status === 'ready' ? p.targets.items : [];
  // A university chooses between summaries ("all groups", "all corpuses") and one group: the field is asked as
  // "what to show", and the options come in two named groups.
  const what =
    p.target === TARGET_CORPS || (p.allowAll && items.some((o) => o.id === TARGET_CORPS));
  const targetName = sector ? t(what ? 'screens.tpl.targetWhat' : sector.target) : '';
  const showTarget = sector !== null && !closedCurrent && !locked;
  // A screen already bound to "all" keeps showing it, even where it cannot be chosen again.
  const summary =
    p.allowAll || p.target === TARGET_ALL ? (
      <option value={TARGET_ALL}>{sector ? t(sector.all) : ''}</option>
    ) : null;
  // "Every corpus" is like "all groups": an account limited to branches does not get it.
  const corps = items
    .filter((o) => o.id === TARGET_CORPS && (p.allowAll || p.target === TARGET_CORPS))
    .map((o) => (
      <option key={o.id} value={o.id}>
        {o.name}
      </option>
    ));
  const list = items
    .filter((o) => o.id !== TARGET_CORPS)
    .map((o) => (
      <option key={o.id} value={o.id}>
        {o.name}
      </option>
    ));
  const box = useRef<HTMLDivElement>(null);
  const targetSelect = useRef<HTMLSelectElement>(null);
  const retried = useRef(false);
  // After a retry the focus waits in the (never unmounted) box and goes to the list once it is there.
  useEffect(() => {
    if (p.targets.status !== 'ready' || !retried.current) return;
    retried.current = false;
    targetSelect.current?.focus();
  }, [p.targets.status]);
  const noteBy = locked || closedCurrent ? p.whyId : undefined;
  const templateAria = fieldAria(templateId, p.errors.template);
  const templateDescribedBy =
    [templateAria['aria-describedby'], noteBy].filter(Boolean).join(' ') || undefined;
  const note = locked
    ? t('screens.tpl.lockedNote')
    : closedCurrent
      ? t('screens.tpl.closedNote')
      : null;

  return (
    <fieldset className={styles.tplBox} disabled={p.disabled}>
      <legend>{t('screens.tpl.legend')}</legend>
      <p className={schedule.hint}>{t('screens.tpl.hint')}</p>
      <div className={styles.editGrid}>
        <EditField id={templateId} label={t('screens.tpl.field')} error={p.errors.template}>
          <select
            id={templateId}
            data-template-select
            aria-label={tf('screens.tpl.fieldOf', { name: p.screenName })}
            value={p.template}
            onChange={(e) => p.onTemplate(e.target.value as ScreenTemplate)}
            {...templateAria}
            aria-describedby={templateDescribedBy}
          >
            {open.length > 0 ? (
              <optgroup label={t('screens.tpl.groupOpen')}>
                {open.map((tpl) => option(tpl, false))}
              </optgroup>
            ) : null}
            {view.length > 0 ? (
              <optgroup label={t('screens.tpl.groupLocked')}>
                {view.map((tpl) => option(tpl, true))}
              </optgroup>
            ) : null}
          </select>
          {note ? (
            <p id={p.whyId} className={schedule.hint}>
              {note}
            </p>
          ) : null}
        </EditField>
        {showTarget && sector ? (
          <EditField id={targetId} label={targetName} error={p.errors.target}>
            <select
              id={targetId}
              ref={targetSelect}
              data-target-select
              aria-label={
                what
                  ? tf('screens.tpl.targetWhatOf', { name: p.screenName })
                  : tf('screens.tpl.targetOf', { target: targetName, name: p.screenName })
              }
              aria-busy={p.targets.status === 'loading' || undefined}
              value={p.target}
              disabled={p.targets.status !== 'ready'}
              onChange={(e) => p.onTarget(e.target.value)}
              {...fieldAria(targetId, p.errors.target)}
            >
              <option value={TARGET_NONE}>{t('screens.tpl.choose')}</option>
              {what ? (
                <>
                  <optgroup label={t('screens.tpl.groupSummary')}>
                    {summary}
                    {corps}
                  </optgroup>
                  <optgroup label={t('screens.tpl.groupEducation')}>{list}</optgroup>
                </>
              ) : (
                <>
                  {summary}
                  {corps}
                  {list}
                </>
              )}
            </select>
            {p.target === TARGET_CORPS ? (
              <p className={schedule.hint}>{t('screens.tpl.allCorpsHint')}</p>
            ) : null}
          </EditField>
        ) : null}
      </div>
      {showTarget ? (
        <div
          ref={box}
          tabIndex={-1}
          data-recover
          aria-busy={p.targets.status === 'loading' || undefined}
        >
          {p.targets.status === 'loading' ? (
            <p id={p.whyId} className={schedule.hint}>
              {t('screens.tpl.loading')}
            </p>
          ) : null}
          {p.targets.status === 'error' ? (
            <div role="alert" id={p.whyId} className={schedule.alert}>
              <p>
                {t('screens.tpl.loadError')}: {p.targets.message}
              </p>
              <button
                type="button"
                className={schedule.btn}
                onClick={() => {
                  retried.current = true;
                  box.current?.focus();
                  p.onRetry();
                }}
              >
                {t('screens.retry')}
              </button>
            </div>
          ) : null}
          {p.targets.status === 'ready' && p.target === TARGET_NONE ? (
            <p id={p.whyId} className={schedule.hint}>
              {t('screens.tpl.chooseFirst')}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className={styles.previewRow}>
        <label>
          {t('screens.tpl.previewTheme')}
          <select value={theme} onChange={(e) => setTheme(e.target.value as ThemeId)}>
            {THEMES.map((th) => (
              <option key={th.id} value={th.id}>
                {t(th.label)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('screens.tpl.previewLang')}
          <select value={lang} onChange={(e) => setLang(e.target.value as '' | 'uk' | 'en')}>
            <option value="">{t('screens.tpl.langRotation')}</option>
            <option value="uk">{t('screens.tpl.langUk')}</option>
            <option value="en">{t('screens.tpl.langEn')}</option>
          </select>
        </label>
        <a
          className={`${schedule.btn} ${styles.previewLink}`}
          data-preview
          href={previewUrl(p.template, theme, lang || null)}
          target="_blank"
          rel="noopener"
          aria-describedby={previewHintId}
        >
          {t('screens.tpl.preview')}
        </a>
        <span id={previewHintId} className={schedule.hint}>
          {t('screens.tpl.previewHint')}
        </span>
      </div>
    </fieldset>
  );
}
