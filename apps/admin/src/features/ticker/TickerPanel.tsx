import {
  pruneZones,
  sameIds,
  kyivWallToInstant,
  TICKER_LIMITS,
  TICKER_SPEEDS,
  tickerUpdateSchema,
  type Ticker,
  type TickerSpeed,
} from '@medtablo/shared';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { getLangRotation } from '../../api/langRotation.js';
import { listFloors } from '../../api/floors.js';
import { getTicker, saveTicker } from '../../api/ticker.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, type MessageKey } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Ticker.module.css';

const SPEED_LABEL: Record<TickerSpeed, MessageKey> = {
  slow: 'ticker.speedSlow',
  normal: 'ticker.speedNormal',
  fast: 'ticker.speedFast',
};

type PeriodState = 'always' | 'scheduled' | 'active' | 'ended';

/** Where "now" sits in the period (the browser clock is enough for a hint). */
function periodState(from: string | null, to: string | null, now: number): PeriodState {
  const f = from ? kyivWallToInstant(from) : null;
  const e = to ? kyivWallToInstant(to) : null;
  if (f === null && e === null) return 'always';
  if (f !== null && now < f) return 'scheduled';
  if (e !== null && now >= e) return 'ended';
  return 'active';
}

const STATE_LABEL: Record<PeriodState, MessageKey> = {
  always: 'ticker.statusAlways',
  scheduled: 'ticker.statusScheduled',
  active: 'ticker.statusActive',
  ended: 'ticker.statusEnded',
};

const sameTexts = (a: Record<string, string>, b: Record<string, string>) => {
  const ka = Object.keys(a).filter((k) => a[k]!.trim() !== '');
  const kb = Object.keys(b).filter((k) => b[k]!.trim() !== '');
  return ka.length === kb.length && ka.every((k) => a[k]!.trim() === b[k]?.trim());
};

/** "Рухомий рядок" (task D1): on/off, speed and one text per language of the board rotation. */
export function TickerPanel({ canEdit: roleCanEdit }: { canEdit: boolean }) {
  const state = useAsync(async (signal) => {
    const [view, rotation, floors] = await Promise.all([
      getTicker(signal),
      getLangRotation(signal),
      listFloors(signal, { branch: false }),
    ]);
    const { readOnly = false, otherZones = false, ...ticker } = view;
    return { ticker, readOnly, otherZones, rotation, floors };
  }, []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<Ticker | null>(null);
  const [draft, setDraft] = useState<Ticker | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingId = useId();
  const unchangedId = useId();

  // Zones picked by the user (the radio), also when no floor is ticked yet.
  const [pickFloors, setPickFloors] = useState(false);
  const [lostZones, setLostZones] = useState(false);
  // An explicit "all screens" was saved: the zones the user did not see are gone.
  const [othersCleared, setOthersCleared] = useState(false);

  useEffect(() => {
    if (state.data) {
      const { ticker, floors } = state.data;
      setSaved(ticker);
      // A floor deleted since the save is dropped from the draft (the server would refuse its id);
      // when none is left the line stays "only chosen floors" and the user is told, never silently
      // widened to every screen.
      const { ticker: pruned, lost } = pruneZones(ticker, new Set(floors.map((f) => f.id)));
      setDraft((d) => d ?? pruned);
      setLostZones((l) => l || (lost && !state.data!.otherZones));
      setPickFloors((p) => p || pruned.floorIds.length > 0 || lost || state.data!.otherZones);
    }
  }, [state.data]);

  const panel = (children: React.ReactNode) => (
    <section className={schedule.panel} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('ticker.title')}</h2>
      {children}
    </section>
  );
  if (state.error && !state.data) {
    return panel(
      <div role="alert" className={schedule.alert}>
        <p>
          {t('ticker.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={state.reload}>
          {t('appearance.retry')}
        </button>
      </div>,
    );
  }
  if (!state.data || !draft || !saved) {
    return panel(
      <p role="status" className={schedule.muted}>
        {t('ticker.loading')}
      </p>,
    );
  }

  const { rotation, floors, readOnly } = state.data;
  const otherZones = state.data.otherZones && !othersCleared;
  const canEdit = roleCanEdit && !readOnly;
  const zonesSome = pickFloors;
  // "All screens" chosen while there are zones the user does not see: a change of its own.
  const clearsOthers = otherZones && !pickFloors;
  const status = periodState(draft.from, draft.to, Date.now());
  const names = new Map(rotation.available.map((l) => [l.code, l.name]));
  const shown = rotation.langs;
  const dirty =
    clearsOthers ||
    draft.enabled !== saved.enabled ||
    draft.speed !== saved.speed ||
    draft.from !== saved.from ||
    draft.to !== saved.to ||
    !sameIds(draft.floorIds, saved.floorIds) ||
    !sameTexts(draft.texts, saved.texts);
  const firstText = shown.map((c) => draft.texts[c]?.trim()).find((x) => x) ?? '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canEdit || busy || !draft || !dirty) return;
    if (pickFloors && draft.floorIds.length === 0 && !otherZones) {
      setError(`${t('ticker.saveError')}: ${t('ticker.zonesNeedOne')}`);
      return;
    }
    const parsed = tickerUpdateSchema.safeParse(
      clearsOthers ? { ...draft, allScreens: true } : draft,
    );
    if (!parsed.success) {
      setError(`${t('ticker.saveError')}: ${parsed.error.issues[0]?.message ?? ''}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await saveTicker(parsed.data);
      if (clearsOthers) setOthersCleared(true);
      setSaved(next);
      setDraft(next);
      setLostZones(false);
      announce(t('ticker.saved'));
    } catch (err) {
      setError(
        `${t('ticker.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`${schedule.panel} ${styles.form}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('ticker.title')}</h2>
      <p className={schedule.muted}>{t('ticker.intro')}</p>
      <p className={schedule.muted}>{t('ticker.visibleToAll')}</p>
      {!canEdit ? (
        <p className={schedule.muted} role="note">
          {t(readOnly && roleCanEdit ? 'ticker.branchLimited' : 'ticker.readOnly')}
        </p>
      ) : null}
      <form onSubmit={(e) => void submit(e)} noValidate>
        <fieldset disabled={!canEdit} style={{ border: 0, padding: 0, margin: 0 }}>
          <div className={styles.row}>
            <label className={styles.check}>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
              />
              <span>{t('ticker.enabled')}</span>
            </label>
            <div className={styles.speed}>
              <label htmlFor={`${headingId}-speed`}>{t('ticker.speedLabel')}</label>
              <select
                id={`${headingId}-speed`}
                value={draft.speed}
                onChange={(e) => setDraft({ ...draft, speed: e.target.value as TickerSpeed })}
              >
                {TICKER_SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {t(SPEED_LABEL[s])}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {shown.map((code) => {
            const id = `${headingId}-t-${code}`;
            const value = draft.texts[code] ?? '';
            const over = value.trim().length > TICKER_LIMITS.text;
            return (
              <div key={code} className={styles.textField}>
                <label htmlFor={id}>
                  {t('ticker.textLabel')}: {names.get(code) ?? code} ({code})
                </label>
                <textarea
                  id={id}
                  lang={code}
                  dir="auto"
                  rows={2}
                  value={value}
                  aria-describedby={`${id}-n`}
                  aria-invalid={over || undefined}
                  onChange={(e) =>
                    setDraft({ ...draft, texts: { ...draft.texts, [code]: e.target.value } })
                  }
                />
                <span id={`${id}-n`} className={styles.counter}>
                  {value.trim().length} / {TICKER_LIMITS.text} {t('ticker.counter')}
                </span>
              </div>
            );
          })}
          <p className={schedule.muted}>{t('ticker.fallbackHint')}</p>
          <fieldset className={styles.group}>
            <legend>{t('ticker.periodLegend')}</legend>
            <p className={schedule.muted}>{t('ticker.periodHint')}</p>
            <div className={styles.row}>
              {(['from', 'to'] as const).map((key) => (
                <div key={key} className={styles.speed}>
                  <label htmlFor={`${headingId}-${key}`}>{t(`ticker.${key}`)}</label>
                  <input
                    id={`${headingId}-${key}`}
                    type="datetime-local"
                    step={60}
                    value={draft[key] ?? ''}
                    max="2100-12-31T23:59"
                    onChange={(e) => setDraft({ ...draft, [key]: e.target.value || null })}
                  />
                  <button
                    type="button"
                    className={schedule.btn}
                    disabled={draft[key] === null}
                    aria-label={`${t('ticker.clear')}: ${t(`ticker.${key}`)}`}
                    onClick={() => setDraft({ ...draft, [key]: null })}
                  >
                    {t('ticker.clear')}
                  </button>
                </div>
              ))}
            </div>
            <p role="status" data-period-status={status} className={schedule.muted}>
              {t(STATE_LABEL[status])}
            </p>
          </fieldset>
          <fieldset className={styles.group}>
            <legend>{t('ticker.zonesLegend')}</legend>
            <label className={styles.check}>
              <input
                type="radio"
                name={`${headingId}-zones`}
                checked={!zonesSome}
                onChange={() => {
                  setPickFloors(false);
                  setDraft({ ...draft, floorIds: [] });
                }}
              />
              <span>{t('ticker.zonesAll')}</span>
            </label>
            <label className={styles.check}>
              <input
                type="radio"
                name={`${headingId}-zones`}
                checked={zonesSome}
                disabled={floors.length === 0}
                onChange={() => {
                  setPickFloors(true);
                  if (draft.floorIds.length === 0)
                    setDraft({ ...draft, floorIds: floors.slice(0, 1).map((f) => f.id) });
                }}
              />
              <span>{t('ticker.zonesSome')}</span>
            </label>
            {otherZones ? <p className={schedule.muted}>{t('ticker.zonesOther')}</p> : null}
            {lostZones && pickFloors && draft.floorIds.length === 0 ? (
              <p role="alert" className={schedule.alert}>
                {t('ticker.zonesLost')}
              </p>
            ) : null}
            {floors.length === 0 ? (
              <p className={schedule.muted}>{t('ticker.zonesNoFloors')}</p>
            ) : null}
            {zonesSome ? (
              <div className={styles.floors} role="group" aria-label={t('ticker.zonesLegend')}>
                {floors.map((f) => (
                  <label key={f.id} className={styles.check}>
                    <input
                      type="checkbox"
                      checked={draft.floorIds.includes(f.id)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          floorIds: e.target.checked
                            ? [...draft.floorIds, f.id]
                            : draft.floorIds.filter((x) => x !== f.id),
                        })
                      }
                    />
                    <span>
                      {t('ticker.floorLabel')} {f.number}
                      {f.name ? `: ${f.name}` : ''}
                    </span>
                  </label>
                ))}
                <p className={schedule.muted}>{t('ticker.zonesAllFloorsNote')}</p>
              </div>
            ) : null}
          </fieldset>
        </fieldset>
        <div role="group" aria-label={t('ticker.previewLabel')}>
          <p className={schedule.muted}>{t('ticker.previewLabel')}</p>
          {firstText ? (
            <div className={styles.preview} data-preview>
              {firstText}
            </div>
          ) : (
            <p className={schedule.muted}>{t('ticker.previewEmpty')}</p>
          )}
        </div>
        {canEdit ? (
          <div className={schedule.editFooter}>
            <button
              type="submit"
              className={schedule.primary}
              aria-disabled={!dirty || busy}
              aria-describedby={!dirty && !busy ? unchangedId : undefined}
              data-save-ticker
            >
              {busy ? t('ticker.saving') : t('ticker.save')}
            </button>
            {!dirty && !busy ? (
              <span id={unchangedId} className={schedule.muted}>
                {t('ticker.unchanged')}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
      <p role="status" className={message ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {error ? (
        <p role="alert" className={schedule.error}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
