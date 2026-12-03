import {
  LANG_ROTATION_SECONDS,
  langRotationUpdateSchema,
  type LangRotationView,
} from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/errors.js';
import { getLangRotation, saveLangRotation } from '../../api/langRotation.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import { t, tf } from '../../i18n/uk.js';
import schedule from '../schedule/Schedule.module.css';
import styles from './Languages.module.css';

type Language = LangRotationView['available'][number];

interface Draft {
  /** Chosen codes in rotation order. */
  langs: string[];
  /** The raw text of the field: validated on save, so a half-typed value is never rewritten. */
  seconds: string;
}

const { min: MIN_S, max: MAX_S } = LANG_ROTATION_SECONDS;
const bounds = { min: MIN_S, max: MAX_S };

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((c, i) => c === b[i]);

/** Chosen languages first (in rotation order), then the rest in the order the server lists them. */
function listed(all: readonly Language[], chosen: readonly string[]): Language[] {
  const by = new Map(all.map((l) => [l.code, l]));
  const head = chosen.flatMap((c) => by.get(c) ?? []);
  return [...head, ...all.filter((l) => !chosen.includes(l.code))];
}

const nameList = (all: readonly Language[], codes: readonly string[]) =>
  codes.map((c) => all.find((l) => l.code === c)?.name ?? c).join(', ');

/**
 * Which languages the board shows and how often it switches (task 4.2). Lives on the "Мови" tab
 * for now; task 4.3 puts the language table (with the "show on the board" choice) next to it.
 * Any role may open it; only the admin edits (the server enforces that).
 */
export function LangRotationPanel({ canEdit }: { canEdit: boolean }) {
  const state = useAsync((signal) => getLangRotation(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<LangRotationView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [langsError, setLangsError] = useState<string | null>(null);
  const [secondsError, setSecondsError] = useState<string | null>(null);
  const secondsRef = useRef<HTMLInputElement>(null);
  const boxes = useRef(new Map<string, HTMLInputElement>());
  const moves = useRef(
    new Map<string, { up: HTMLButtonElement | null; down: HTMLButtonElement | null }>(),
  );
  /** After a move the focus stays with the moved language (its button may be disabled now). */
  const refocus = useRef<{ code: string; dir: 'up' | 'down' } | null>(null);
  /** After a toggle the list reorders (React re-inserts the node and the browser drops focus). */
  const refocusBox = useRef<string | null>(null);
  const headingId = useId();
  const secondsId = useId();
  const hintId = useId();
  const secondsErrId = useId();
  const langsErrId = useId();
  const unchangedId = useId();

  useEffect(() => {
    if (state.data) {
      setSaved(state.data);
      setDraft((d) => d ?? { langs: state.data!.langs, seconds: String(state.data!.seconds) });
    }
  }, [state.data]);

  useEffect(() => {
    if (refocusBox.current) {
      boxes.current.get(refocusBox.current)?.focus();
      refocusBox.current = null;
    }
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    const pair = moves.current.get(want.code);
    const first = want.dir === 'up' ? pair?.up : pair?.down;
    const second = want.dir === 'up' ? pair?.down : pair?.up;
    (first && !first.disabled ? first : second)?.focus();
  });

  const shell = (children: React.ReactNode) => (
    <section className={`${schedule.panel} ${styles.panel}`} aria-labelledby={headingId}>
      <h2 id={headingId}>{t('langRotation.title')}</h2>
      {children}
    </section>
  );

  if (state.error && !state.data) {
    return shell(
      <div role="alert" className={schedule.alert}>
        <p>
          {t('langRotation.loadError')}: {state.error}
        </p>
        <button type="button" className={schedule.btn} onClick={state.reload}>
          {t('langRotation.retry')}
        </button>
      </div>,
    );
  }
  if (!draft || !saved) {
    return shell(
      <p role="status" className={schedule.muted}>
        {t('langRotation.loading')}
      </p>,
    );
  }

  if (!canEdit) {
    return shell(
      <>
        <p className={schedule.muted} role="note">
          {t('langRotation.readOnly')}
        </p>
        <p className={styles.current} data-lang-current>
          <span className="sr-only">{t('langRotation.currentLangs')}: </span>
          {nameList(saved.available, saved.langs)}
          {saved.langs.length > 1
            ? `. ${t('langRotation.currentSeconds')}: ${saved.seconds} ${t('langRotation.secondsUnit')}`
            : ''}
        </p>
      </>,
    );
  }

  const parsedSeconds = /^\d+$/.test(draft.seconds.trim()) ? Number(draft.seconds.trim()) : NaN;
  const dirty = !sameList(draft.langs, saved.langs) || parsedSeconds !== saved.seconds;
  const rows = listed(saved.available, draft.langs);
  const nameOf = (code: string) => saved.available.find((l) => l.code === code)?.name ?? code;

  function toggle(code: string, on: boolean) {
    setLangsError(null);
    if (!draft) return;
    const langs = on ? [...draft.langs, code] : draft.langs.filter((c) => c !== code);
    refocusBox.current = code;
    setDraft({ ...draft, langs });
    announce(
      on
        ? tf('langRotation.added', { name: nameOf(code), n: langs.length, total: langs.length })
        : tf('langRotation.removed', { name: nameOf(code) }),
    );
  }

  function move(code: string, dir: 'up' | 'down') {
    if (!draft) return;
    const i = draft.langs.indexOf(code);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= draft.langs.length) return;
    const next = [...draft.langs];
    [next[i], next[j]] = [next[j]!, next[i]!];
    refocus.current = { code, dir };
    setDraft({ ...draft, langs: next });
    announce(tf('langRotation.moved', { name: nameOf(code), n: j + 1, total: next.length }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !draft || !dirty) return;
    if (draft.langs.length === 0) {
      setLangsError(t('langRotation.noLangs'));
      boxes.current.get(rows[0]?.code ?? '')?.focus();
      return;
    }
    const parsed = langRotationUpdateSchema.safeParse({
      langs: draft.langs,
      seconds: parsedSeconds,
    });
    if (!parsed.success) {
      setSecondsError(tf('langRotation.badSeconds', bounds));
      secondsRef.current?.focus();
      return;
    }
    setSecondsError(null);
    setLangsError(null);
    setBusy(true);
    setError(null);
    try {
      const next = await saveLangRotation(parsed.data);
      setSaved(next);
      setDraft({ langs: next.langs, seconds: String(next.seconds) });
      announce(t('langRotation.saved'));
    } catch (err) {
      setError(
        `${t('langRotation.saveError')}: ${err instanceof ApiError ? err.message : t('common.error')}`,
      );
    } finally {
      setBusy(false);
    }
  }

  const summary =
    draft.langs.length > 1
      ? tf('langRotation.summaryMany', { list: nameList(saved.available, draft.langs) })
      : draft.langs.length === 1
        ? t('langRotation.summaryOne')
        : '';

  return (
    <form
      className={`${schedule.panel} ${styles.panel}`}
      aria-labelledby={headingId}
      onSubmit={(e) => void submit(e)}
      noValidate
    >
      <h2 id={headingId}>{t('langRotation.title')}</h2>
      <p className={schedule.muted}>{t('langRotation.intro')}</p>

      <fieldset className={styles.fieldset} aria-describedby={langsError ? langsErrId : undefined}>
        <legend className={styles.legend}>{t('langRotation.langsLegend')}</legend>
        <ol className={styles.list}>
          {rows.map((l) => {
            const pos = draft.langs.indexOf(l.code);
            const on = pos >= 0;
            return (
              <li key={l.code} className={`${styles.item} ${on ? styles.itemOn : ''}`}>
                <label className={styles.check}>
                  <input
                    type="checkbox"
                    data-code={l.code}
                    checked={on}
                    aria-invalid={langsError ? 'true' : undefined}
                    ref={(el) => {
                      if (el) boxes.current.set(l.code, el);
                      else boxes.current.delete(l.code);
                    }}
                    onChange={(e) => toggle(l.code, e.target.checked)}
                  />
                  <span>
                    {l.name} <span className={styles.code}>({l.code})</span>
                  </span>
                </label>
                {on ? (
                  <>
                    <span className={styles.pos}>
                      <span className="sr-only">
                        {tf('langRotation.positionLabel', { n: pos + 1 })}
                      </span>
                      <span aria-hidden="true">{pos + 1}</span>
                    </span>
                    <span className={styles.moves}>
                      <button
                        type="button"
                        className={styles.move}
                        aria-label={tf('langRotation.moveUp', { name: l.name })}
                        disabled={pos === 0}
                        ref={(el) => {
                          const p = moves.current.get(l.code) ?? { up: null, down: null };
                          moves.current.set(l.code, { ...p, up: el });
                        }}
                        onClick={() => move(l.code, 'up')}
                      >
                        <span aria-hidden="true">↑</span>
                      </button>
                      <button
                        type="button"
                        className={styles.move}
                        aria-label={tf('langRotation.moveDown', { name: l.name })}
                        disabled={pos === draft.langs.length - 1}
                        ref={(el) => {
                          const p = moves.current.get(l.code) ?? { up: null, down: null };
                          moves.current.set(l.code, { ...p, down: el });
                        }}
                        onClick={() => move(l.code, 'down')}
                      >
                        <span aria-hidden="true">↓</span>
                      </button>
                    </span>
                  </>
                ) : null}
              </li>
            );
          })}
        </ol>
        {langsError ? (
          <p id={langsErrId} role="alert" className={schedule.fieldError}>
            {langsError}
          </p>
        ) : null}
      </fieldset>

      <div className={schedule.field}>
        <label htmlFor={secondsId}>{t('langRotation.secondsLabel')}</label>
        <input
          id={secondsId}
          ref={secondsRef}
          type="number"
          inputMode="numeric"
          min={MIN_S}
          max={MAX_S}
          step={1}
          value={draft.seconds}
          aria-invalid={secondsError ? 'true' : undefined}
          aria-describedby={`${hintId}${secondsError ? ` ${secondsErrId}` : ''}`}
          onChange={(e) => {
            setSecondsError(null);
            setDraft({ ...draft, seconds: e.target.value });
          }}
        />
        <span id={hintId} className={schedule.muted}>
          {tf('langRotation.secondsHint', bounds)}
        </span>
        {secondsError ? (
          <span id={secondsErrId} className={schedule.fieldError}>
            {secondsError}
          </span>
        ) : null}
      </div>

      {summary ? <p className={schedule.muted}>{summary}</p> : null}

      <div className={styles.actions}>
        <button
          type="submit"
          className={schedule.primary}
          aria-disabled={!dirty || busy}
          aria-describedby={!dirty && !busy ? unchangedId : undefined}
          data-save-langs
        >
          {busy ? t('langRotation.saving') : t('langRotation.save')}
        </button>
        {!dirty && !busy ? (
          <span id={unchangedId} className={schedule.muted}>
            {t('langRotation.unchanged')}
          </span>
        ) : null}
      </div>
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
