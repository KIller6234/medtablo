import {
  ALERT_NO_DATA_SLOTS,
  ALERT_OBLASTS,
  SIREN_SECONDS,
  alertSettingsSchema,
  type AlertRegionOption,
  type AlertSettingsView,
} from '@medtablo/shared';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { getAlertRegions, getAlertSettings, saveAlertSettings } from '../../api/alerts.js';
import { ApiError } from '../../api/errors.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Alerts.module.css';

const same = (a: AlertSettingsView, b: AlertSettingsView) =>
  a.oblast === b.oblast &&
  (a.regionId ?? '') === (b.regionId ?? '') &&
  a.partialAsYellow === b.partialAsYellow &&
  a.siren === b.siren &&
  a.sirenSeconds === b.sirenSeconds &&
  a.showMap === b.showMap;

/** Oblast + optional district/community from the server list (ADR 0015), partial-as-yellow, siren. */
export function AlertSettingsForm({
  canEdit,
  onSaved,
}: {
  canEdit: boolean;
  onSaved?: () => void;
}) {
  const state = useAsync((signal) => getAlertSettings(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<AlertSettingsView | null>(null);
  const [draft, setDraft] = useState<AlertSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regionError, setRegionError] = useState<string | null>(null);
  const [secondsError, setSecondsError] = useState<string | null>(null);
  const secondsRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const regionRef = useRef<HTMLSelectElement>(null);
  const id = useId();
  const mapId = `${id}-map`;
  const oblastHintId = `${id}-oblast-hint`;
  const [oblastId, searchId, searchHintId, regionId, regionErrId, regionHintId] = [
    `${id}-oblast`,
    `${id}-search`,
    `${id}-search-hint`,
    `${id}-region`,
    `${id}-region-err`,
    `${id}-region-hint`,
  ];
  const [secondsId, secondsHintId, secondsErrId] = [
    `${id}-seconds`,
    `${id}-seconds-hint`,
    `${id}-seconds-err`,
  ];
  const [partialId, sirenId, unchangedId] = [`${id}-partial`, `${id}-siren`, `${id}-unchanged`];
  const oblast = draft?.oblast ?? null;
  // The list of the chosen oblast: a static server list, no provider request. Nothing to load for
  // "not chosen" or for slots the provider does not cover.
  const noData = oblast !== null && ALERT_NO_DATA_SLOTS.includes(oblast);
  const loaded = useAsync(
    async (signal) => ({
      oblast,
      items:
        oblast === null || noData
          ? ([] as AlertRegionOption[])
          : await getAlertRegions(oblast, signal),
    }),
    [oblast, noData],
  );
  // `useAsync` keeps the previous data while a new load runs: a list of ANOTHER oblast is never shown.
  const regions = {
    ...loaded,
    data: loaded.data && loaded.data.oblast === oblast ? loaded.data.items : undefined,
  };
  const options = useMemo(
    () => filterRegions(regions.data ?? [], search, draft?.regionId ?? null),
    [regions.data, search, draft?.regionId],
  );

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? state.data ?? null);
    }
  }, [state.data]);

  const heading = <h2 id={`${id}-h`}>{t('alerts.settingsTitle')}</h2>;

  if (state.error && !state.data) {
    return (
      <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={`${id}-h`}>
        {heading}
        <div role="alert" className={schedule.alert}>
          <p>
            {t('alerts.loadError')}: {state.error}
          </p>
          <button type="button" className={schedule.btn} onClick={state.reload}>
            {t('alerts.retry')}
          </button>
        </div>
      </section>
    );
  }
  if (!draft || !saved) {
    return (
      <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={`${id}-h`}>
        {heading}
        <p role="status" className={schedule.muted}>
          {t('alerts.loading')}
        </p>
      </section>
    );
  }

  const dirty = !same(draft, saved);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !draft || !dirty) return;
    const parsed = alertSettingsSchema.safeParse({ ...draft, regionId: draft.regionId ?? '' });
    if (!parsed.success) {
      const secondsBad = parsed.error.issues.some((i) => i.path[0] === 'sirenSeconds');
      if (secondsBad) {
        setSecondsError(t('alerts.sirenSecondsInvalid'));
        secondsRef.current?.focus();
      } else {
        setRegionError(t('alerts.regionInvalid'));
        regionRef.current?.focus();
      }
      return;
    }
    setRegionError(null);
    setSecondsError(null);
    setBusy(true);
    setError(null);
    try {
      const next = await saveAlertSettings(parsed.data);
      setSaved(next);
      setDraft(next);
      announce(t('alerts.saved'));
      onSaved?.();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'region_invalid') {
        // About the region field: show it there and move focus to it.
        setRegionError(err.message);
        regionRef.current?.focus();
        return;
      }
      setError(
        `${t('alerts.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const readOnly = !canEdit;
  return (
    <form
      className={`${schedule.panel} ${styles.form}`}
      aria-labelledby={`${id}-h`}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      {heading}
      <p className={schedule.muted}>{t('alerts.intro')}</p>
      {readOnly ? (
        <p className={schedule.muted} role="note">
          {t('alerts.readOnly')}
        </p>
      ) : null}

      <div className={`${schedule.field} ${styles.wide}`}>
        <label htmlFor={oblastId}>{t('alerts.oblastLabel')}</label>
        <select
          id={oblastId}
          value={draft.oblast === null ? '' : String(draft.oblast)}
          disabled={readOnly}
          aria-describedby={oblastHintId}
          onChange={(e) => {
            // The selection belongs to one oblast: changing it clears the district/community.
            setRegionError(null);
            setSearch('');
            setDraft({
              ...draft,
              oblast: e.target.value === '' ? null : Number(e.target.value),
              regionId: null,
            });
          }}
        >
          <option value="">{t('alerts.oblastNone')}</option>
          {ALERT_OBLASTS.map((name, i) => (
            <option key={name} value={String(i)}>
              {name}
            </option>
          ))}
        </select>
        <p id={oblastHintId} className={styles.hint}>
          {t('alerts.oblastHint')}
        </p>
      </div>

      {oblast !== null ? (
        noData ? (
          <p className={schedule.muted} role="note">
            {t('alerts.regionNoData')}
          </p>
        ) : regions.error && !regions.data ? (
          <div role="alert" className={schedule.alert}>
            <p>
              {t('alerts.regionLoadError')}: {regions.error}
            </p>
            <button type="button" className={schedule.btn} onClick={() => void regions.reload()}>
              {t('alerts.retry')}
            </button>
          </div>
        ) : regions.loading && !regions.data ? (
          <p role="status" className={schedule.muted}>
            {t('alerts.regionLoading')}
          </p>
        ) : (regions.data ?? []).length === 0 ? (
          <p className={schedule.muted} role="note">
            {t('alerts.regionNoList')}
          </p>
        ) : (
          <>
            <div className={`${schedule.field} ${styles.wide}`}>
              <label htmlFor={searchId}>{t('alerts.regionSearchLabel')}</label>
              <input
                id={searchId}
                type="search"
                autoComplete="off"
                value={search}
                readOnly={readOnly}
                aria-describedby={searchHintId}
                aria-controls={regionId}
                onChange={(e) => setSearch(e.target.value)}
              />
              <p id={searchHintId} className={styles.hint}>
                {t('alerts.regionSearchHint')}
              </p>
            </div>
            <div className={`${schedule.field} ${styles.wide}`}>
              <label htmlFor={regionId}>{t('alerts.regionListLabel')}</label>
              <select
                id={regionId}
                ref={regionRef}
                size={7}
                value={draft.regionId ?? ''}
                disabled={readOnly}
                aria-invalid={regionError ? 'true' : undefined}
                aria-describedby={regionError ? `${regionHintId} ${regionErrId}` : regionHintId}
                onChange={(e) => {
                  setRegionError(null);
                  setDraft({ ...draft, regionId: e.target.value === '' ? null : e.target.value });
                }}
              >
                <option value="">{t('alerts.regionWholeOblast')}</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {regionLabel(o, regions.data ?? [])}
                  </option>
                ))}
              </select>
              <p aria-live="polite" className={styles.hint}>
                {search && !options.some((o) => o.id !== draft.regionId)
                  ? t('alerts.regionNone')
                  : ''}
              </p>
              <p id={regionHintId} className={styles.hint}>
                {t('alerts.regionListHint')}
              </p>
              {regionError ? (
                <p id={regionErrId} role="alert" className={schedule.fieldError}>
                  {regionError}
                </p>
              ) : null}
            </div>
          </>
        )
      ) : null}

      <div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.partialAsYellow}
            disabled={readOnly}
            aria-describedby={partialId}
            onChange={(e) => setDraft({ ...draft, partialAsYellow: e.target.checked })}
          />
          <span>{t('alerts.partialLabel')}</span>
        </label>
        <p id={partialId} className={styles.hint}>
          {t('alerts.partialHint')}
        </p>
      </div>

      <div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.siren}
            disabled={readOnly}
            aria-describedby={sirenId}
            onChange={(e) => setDraft({ ...draft, siren: e.target.checked })}
          />
          <span>{t('alerts.sirenLabel')}</span>
        </label>
        <p id={sirenId} className={styles.hint}>
          {t('alerts.sirenHint')}
        </p>
      </div>

      <div className={`${schedule.field} ${styles.wide}`}>
        <label htmlFor={secondsId}>{t('alerts.sirenSecondsLabel')}</label>
        <input
          id={secondsId}
          ref={secondsRef}
          type="number"
          inputMode="numeric"
          min={SIREN_SECONDS.min}
          max={SIREN_SECONDS.max}
          step={1}
          value={Number.isNaN(draft.sirenSeconds) ? '' : draft.sirenSeconds}
          readOnly={readOnly}
          aria-invalid={secondsError ? 'true' : undefined}
          aria-describedby={secondsError ? `${secondsHintId} ${secondsErrId}` : secondsHintId}
          onChange={(e) => {
            setSecondsError(null);
            setDraft({
              ...draft,
              sirenSeconds: e.target.value === '' ? Number.NaN : Number(e.target.value),
            });
          }}
        />
        <p id={secondsHintId} className={styles.hint}>
          {t('alerts.sirenSecondsHint')}
        </p>
        {secondsError ? (
          <p id={secondsErrId} role="alert" className={schedule.fieldError}>
            {secondsError}
          </p>
        ) : null}
      </div>

      <div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={draft.showMap}
            disabled={readOnly}
            aria-describedby={mapId}
            onChange={(e) => setDraft({ ...draft, showMap: e.target.checked })}
          />
          <span>{t('alerts.mapLabel')}</span>
        </label>
        <p id={mapId} className={styles.hint}>
          {t('alerts.mapHint')}
        </p>
      </div>

      {canEdit ? (
        <div className={styles.actions}>
          <button
            type="submit"
            className={schedule.primary}
            aria-disabled={!dirty || busy}
            aria-describedby={!dirty && !busy ? unchangedId : undefined}
          >
            {busy ? t('alerts.saving') : t('alerts.save')}
          </button>
          {!dirty && !busy ? (
            <span id={unchangedId} className={schedule.muted}>
              {t('alerts.unchanged')}
            </span>
          ) : null}
        </div>
      ) : null}
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
    </form>
  );
}

/** Districts first (the server sends them so), communities with their district in brackets. */
function regionLabel(o: AlertRegionOption, all: readonly AlertRegionOption[]): string {
  if (o.type === 'District' || !o.districtId) return o.name;
  const d = all.find((x) => x.id === o.districtId);
  return d ? `${o.name} (${d.name})` : o.name;
}

/** Client-side filter by name; the current selection always stays in the list. */
function filterRegions(
  list: readonly AlertRegionOption[],
  query: string,
  selected: string | null,
): AlertRegionOption[] {
  // Names are written with ’, ʼ or ' and people type whichever their keyboard has.
  const fold = (v: string) => v.toLocaleLowerCase('uk').replace(/[’ʼ‘`´]/g, "'");
  const q = fold(query.trim());
  if (!q) return [...list];
  return list.filter((o) => o.id === selected || fold(o.name).includes(q));
}
