import {
  LANG_ROTATION_SECONDS,
  langRotationUpdateSchema,
  type LangRotationView,
  type LanguageListItem,
} from '@medtablo/shared';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { getLangRotation, saveLangRotation } from '../../api/langRotation.js';
import { deleteLanguage, exportLanguageFiles, listLanguages } from '../../api/languages.js';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { useAsync } from '../../app/hooks/useAsync.js';
import schedule from '../schedule/Schedule.module.css';
import { ImportDialog } from './ImportDialog.js';
import { CreateLanguageDialog, DeleteLanguageDialog } from './LanguageDialogs.js';
import { useLeaveGuard } from './leaveGuard.js';
import { lt, ltf } from './messages.js';
import { useFocusAboveBar } from './SaveBar.js';
import { describeSaveError } from './saveError.js';
import styles from './Languages.module.css';

interface Props {
  /** Admin: add, choose and order the shown languages, delete. Others read and open the editor. */
  canManage: boolean;
}

interface Draft {
  /** Shown codes in rotation order. */
  langs: string[];
  /** The raw text of the field: validated on save, so a half-typed value is never rewritten. */
  seconds: string;
}

const { min: MIN_S, max: MAX_S } = LANG_ROTATION_SECONDS;
const bounds = { min: MIN_S, max: MAX_S };

/**
 * The badge rule (ADR 0011 amendment 4.3b): a non-built-in language with nothing translated at
 * all (0 strings AND 0 doctor fields AND 0 floor fields) is shown on the board in Ukrainian.
 */
export const hasNoTranslations = (l: LanguageListItem) =>
  !l.builtin && l.strings.done === 0 && l.doctors.done === 0 && l.floors.done === 0;

const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((c, i) => c === b[i]);

function Stat({ label, done, total }: { label: string; done: number; total: number }) {
  const full = total > 0 && done >= total;
  return (
    <span className={styles.stat}>
      <span className={styles.statLabel} aria-hidden="true">
        {label}
      </span>
      <span className={styles.statText} aria-hidden="true">
        {ltf('list.progress', { done, total })}
      </span>
      <progress
        className={full ? styles.progressFull : styles.progress}
        max={Math.max(total, 1)}
        value={total === 0 ? 0 : done}
        aria-label={ltf('list.progressLabel', { what: label, done, total })}
      />
    </span>
  );
}

/**
 * One list of the organization's languages (task 4.3b): the shown ones in rotation order (arrows),
 * then the others under «Не показуються». The interval and ONE save button sit below. Adding and
 * deleting a language are immediate (dialogs); choosing and ordering are saved with the button.
 * `enabled` is not a separate switch any more: showing a language that is disabled enables it.
 */
export function LanguagesPanel({ canManage }: Props) {
  const list = useAsync((signal) => listLanguages(signal), []);
  const rotation = useAsync((signal) => getLangRotation(signal), []);
  const { message, announce } = useAnnouncer();
  const [saved, setSaved] = useState<LangRotationView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [langsError, setLangsError] = useState<string | null>(null);
  const [secondsError, setSecondsError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<LanguageListItem | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [created, setCreated] = useState<LanguageListItem | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const saveArea = useRef<HTMLDivElement>(null);
  const secondsRef = useRef<HTMLInputElement>(null);
  const boxes = useRef(new Map<string, HTMLInputElement>());
  const moves = useRef(
    new Map<string, { up: HTMLButtonElement | null; down: HTMLButtonElement | null }>(),
  );
  const refocus = useRef<{ code: string; dir: 'up' | 'down' } | null>(null);
  const refocusBox = useRef<string | null>(null);
  const focusHeading = useRef(false);
  const headingId = useId();
  const legendId = useId();
  const shownId = useId();
  const hiddenId = useId();
  const secondsId = useId();
  const hintId = useId();
  const secondsErrId = useId();
  const langsErrId = useId();
  const unchangedId = useId();
  const items = list.data;

  useEffect(() => {
    const data = rotation.data;
    if (!data) return;
    setSaved(data);
    setDraft((d) => d ?? { langs: data.langs, seconds: String(data.seconds) });
  }, [rotation.data]);

  // Focus after a reorder/toggle (React re-inserts the node) and after a delete (the row is gone).
  useEffect(() => {
    if (refocusBox.current) {
      boxes.current.get(refocusBox.current)?.focus();
      refocusBox.current = null;
    }
    if (focusHeading.current && !removing) {
      focusHeading.current = false;
      headingRef.current?.focus();
    }
    const want = refocus.current;
    if (!want) return;
    refocus.current = null;
    const pair = moves.current.get(want.code);
    const first = want.dir === 'up' ? pair?.up : pair?.down;
    const second = want.dir === 'up' ? pair?.down : pair?.up;
    (first && !first.disabled ? first : second)?.focus();
  });

  const nameOf = (code: string) => items?.find((l) => l.code === code)?.name ?? code;

  function toggle(code: string, on: boolean) {
    if (!draft) return;
    setLangsError(null);
    const langs = on ? [...draft.langs, code] : draft.langs.filter((c) => c !== code);
    refocusBox.current = code;
    setDraft({ ...draft, langs });
    announce(
      on
        ? ltf('rotation.added', { name: nameOf(code), n: langs.length, total: langs.length })
        : ltf('rotation.removed', { name: nameOf(code) }),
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
    announce(ltf('rotation.moved', { name: nameOf(code), n: j + 1, total: next.length }));
  }

  const parsedSeconds =
    draft && /^\d+$/.test(draft.seconds.trim()) ? Number(draft.seconds.trim()) : NaN;
  const dirty =
    !!draft && !!saved && (!sameList(draft.langs, saved.langs) || parsedSeconds !== saved.seconds);
  const { dialog: leaveDialog } = useLeaveGuard(canManage && dirty);
  useFocusAboveBar(saveArea, canManage && !!items && !!draft && !!saved);
  /** The row's place on the board differs from what is saved (shown/hidden or position). */
  const pendingOf = (code: string) => {
    if (!draft || !saved) return false;
    return draft.langs.indexOf(code) !== saved.langs.indexOf(code);
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !draft || !dirty || !items) return;
    if (draft.langs.length === 0) {
      setLangsError(lt('rotation.noLangs'));
      boxes.current.get(items[0]?.code ?? '')?.focus();
      return;
    }
    const parsed = langRotationUpdateSchema.safeParse({
      langs: draft.langs,
      seconds: parsedSeconds,
    });
    if (!parsed.success) {
      setSecondsError(ltf('rotation.badSeconds', bounds));
      secondsRef.current?.focus();
      return;
    }
    setSecondsError(null);
    setLangsError(null);
    setBusy(true);
    setError(null);
    try {
      // One request: the server switches a disabled language on in the same transaction.
      const next = await saveLangRotation(parsed.data);
      setSaved(next);
      setDraft({ langs: next.langs, seconds: String(next.seconds) });
      announce(lt('rotation.saved'));
      void list.reload(); // "у ротації" marks and counters
    } catch (err) {
      setError(`${lt('rotation.saveError')}: ${describeSaveError(err).message}`);
    } finally {
      setBusy(false);
    }
  }

  /** Export: the server sends the folder as JSON texts, the zip is built here (lazy chunk). */
  async function exportOne(l: LanguageListItem) {
    if (exporting) return;
    setExporting(l.code);
    announce(lt('io.exporting'), { quiet: true });
    try {
      const [{ buildLocaleZip, downloadBytes }, data] = await Promise.all([
        import('./localeZip.js'),
        exportLanguageFiles(l.code),
      ]);
      const file = `${l.code}.zip`;
      downloadBytes(file, buildLocaleZip(data.files));
      announce(ltf('io.exported', { file }));
    } catch (err) {
      announce(`${lt('io.exportError')}: ${describeSaveError(err).message}`);
    } finally {
      setExporting(null);
    }
  }

  async function remove(l: LanguageListItem) {
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await deleteLanguage(l.code);
      list.setData((prev) => prev?.filter((x) => x.code !== l.code));
      // The server took it out of the rotation too.
      setSaved((s) => (s ? { ...s, langs: s.langs.filter((c) => c !== l.code) } : s));
      setDraft((d) => (d ? { ...d, langs: d.langs.filter((c) => c !== l.code) } : d));
      setRemoving(null);
      announce(ltf('list.deleted', { name: l.name }));
      focusHeading.current = true;
    } catch (err) {
      setRemoveError(describeSaveError(err).message);
    } finally {
      setRemoveBusy(false);
    }
  }

  /** "Remove from the board instead": the saved rotation without it (other draft edits stay). */
  async function hideInstead(l: LanguageListItem) {
    if (!saved) return;
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      const next = await saveLangRotation({
        langs: saved.langs.filter((c) => c !== l.code),
        seconds: saved.seconds,
      });
      setSaved(next);
      setDraft((d) => (d ? { ...d, langs: d.langs.filter((c) => c !== l.code) } : d));
      setRemoving(null);
      announce(ltf('list.hidden', { name: l.name }));
      void list.reload();
    } catch (err) {
      setRemoveError(describeSaveError(err).message);
    } finally {
      setRemoveBusy(false);
    }
  }

  const loadError = (list.error && !items) || (rotation.error && !rotation.data);
  const header = (
    <div className={styles.headRow}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1}>
        {lt('list.title')}
      </h2>
      {canManage ? (
        <button
          type="button"
          className={schedule.primary}
          data-add-language
          onClick={() => setCreating(true)}
        >
          {lt('list.add')}
        </button>
      ) : null}
      {canManage ? (
        <button
          type="button"
          className={schedule.btn}
          data-import-language
          onClick={() => setImporting(true)}
        >
          {lt('io.importButton')}
        </button>
      ) : null}
    </div>
  );

  let body: React.ReactNode;
  if (loadError) {
    body = (
      <div role="alert" className={schedule.alert}>
        <p>
          {lt('list.loadError')}: {list.error ?? rotation.error}
        </p>
        <button
          type="button"
          className={schedule.btn}
          onClick={() => {
            void list.reload();
            void rotation.reload();
          }}
        >
          {lt('rotation.retry')}
        </button>
      </div>
    );
  } else if (!items || !draft || !saved) {
    body = (
      <p role="status" className={schedule.muted}>
        {lt('list.loading')}
      </p>
    );
  } else {
    const shownCodes = canManage ? draft.langs : saved.langs;
    const byCode = new Map(items.map((l) => [l.code, l]));
    const shown = shownCodes.flatMap((c) => byCode.get(c) ?? []);
    const hidden = items.filter((l) => !shownCodes.includes(l.code));
    const row = (l: LanguageListItem, pos: number) => (
      <LanguageRow
        key={l.code}
        item={l}
        pos={pos}
        count={shown.length}
        canManage={canManage}
        pending={canManage && pendingOf(l.code)}
        invalid={!!langsError}
        setBox={(el) => {
          if (el) boxes.current.set(l.code, el);
          else boxes.current.delete(l.code);
        }}
        setMove={(dir, el) => {
          const p = moves.current.get(l.code) ?? { up: null, down: null };
          moves.current.set(l.code, { ...p, [dir]: el });
        }}
        onToggle={(on) => toggle(l.code, on)}
        onMove={(dir) => move(l.code, dir)}
        exporting={exporting === l.code}
        onExport={() => void exportOne(l)}
        onDelete={() => {
          setRemoveError(null);
          setRemoving(l);
        }}
      />
    );
    const summary =
      shownCodes.length > 1
        ? ltf('rotation.summaryMany', { list: shownCodes.map(nameOf).join(', ') })
        : shownCodes.length === 1
          ? lt('rotation.summaryOne')
          : '';
    const lists = (
      <>
        <div role="group" aria-labelledby={shownId} className={styles.subList}>
          <h3 id={shownId} className={styles.subTitle}>
            {lt('list.shownTitle')}
          </h3>
          {shown.length > 0 ? (
            <ol className={styles.list}>{shown.map((l, i) => row(l, i + 1))}</ol>
          ) : (
            <p className={schedule.muted}>{lt('list.shownEmpty')}</p>
          )}
        </div>
        <div role="group" aria-labelledby={hiddenId} className={styles.subList}>
          <h3 id={hiddenId} className={styles.subTitle}>
            {lt('list.hiddenTitle')}
          </h3>
          {hidden.length > 0 ? (
            <ul className={styles.list}>{hidden.map((l) => row(l, 0))}</ul>
          ) : (
            <p className={schedule.muted}>{lt('list.hiddenEmpty')}</p>
          )}
        </div>
      </>
    );
    body = canManage ? (
      <form onSubmit={(e) => void submit(e)} noValidate className={styles.form}>
        <fieldset
          className={styles.fieldset}
          aria-labelledby={legendId}
          aria-describedby={langsError ? langsErrId : undefined}
        >
          <legend id={legendId} className="sr-only">
            {lt('rotation.langsLegend')}
          </legend>
          {lists}
          {langsError ? (
            <p id={langsErrId} role="alert" className={schedule.fieldError}>
              {langsError}
            </p>
          ) : null}
        </fieldset>
        {dirty ? (
          <p className={styles.dirtyNote}>
            <span aria-hidden="true">● </span>
            {lt('list.dirtyNote')}
          </p>
        ) : null}
        <div className={`${schedule.field} ${styles.seconds}`}>
          <label htmlFor={secondsId}>{lt('rotation.secondsLabel')}</label>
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
            {ltf('rotation.secondsHint', bounds)}
          </span>
          {secondsError ? (
            <span id={secondsErrId} className={schedule.fieldError}>
              {secondsError}
            </span>
          ) : null}
        </div>
        {summary ? <p className={schedule.muted}>{summary}</p> : null}
        <div ref={saveArea} className={`${styles.actions} ${styles.saveArea}`} data-save-bar>
          <button
            type="submit"
            className={schedule.primary}
            aria-disabled={!dirty || busy}
            aria-describedby={!dirty && !busy ? unchangedId : undefined}
            data-save-langs
          >
            {busy ? lt('rotation.saving') : lt('rotation.save')}
          </button>
          {!dirty && !busy ? (
            <span id={unchangedId} className={schedule.muted}>
              {lt('rotation.unchanged')}
            </span>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className={schedule.error}>
            {error}
          </p>
        ) : null}
      </form>
    ) : (
      <>
        {lists}
        <p className={styles.current} data-lang-current>
          {shownCodes.length > 1
            ? `${lt('rotation.currentSeconds')}: ${saved.seconds} ${lt('rotation.secondsUnit')}`
            : lt('rotation.summaryOne')}
        </p>
      </>
    );
  }

  return (
    <section className={`${schedule.panel} ${styles.panel}`} aria-labelledby={headingId}>
      {header}
      <p className={`${schedule.muted} ${styles.intro}`}>
        {canManage ? lt('list.intro') : lt('list.readOnly')}
      </p>
      {created ? (
        <div className={styles.banner} data-created>
          <p>{ltf('list.created', { name: created.name })}</p>
          <button
            type="button"
            className={schedule.btn}
            onClick={() => boxes.current.get(created.code)?.focus()}
          >
            {lt('list.toRow')}
          </button>
          <button type="button" className={schedule.btn} onClick={() => setCreated(null)}>
            {lt('list.dismiss')}
          </button>
        </div>
      ) : null}
      {body}
      {/* One visible message at a time: while the banner says "added", the status is only read out. */}
      <p role="status" className={message && !created ? schedule.status : 'sr-only'}>
        {message}
      </p>
      {leaveDialog}
      {creating ? (
        <CreateLanguageDialog
          onClose={() => setCreating(false)}
          onCreated={(item) => {
            list.setData((prev) => [...(prev ?? []), item]);
            setCreating(false);
            setCreated(item);
            announce(ltf('list.created', { name: item.name }));
          }}
        />
      ) : null}
      {importing ? (
        <ImportDialog
          onClose={() => setImporting(false)}
          onDone={(res, name) => {
            setImporting(false);
            void list.reload();
            announce(
              res.created
                ? ltf('io.doneCreated', { name, added: res.added })
                : res.added + res.changed + res.cleared === 0
                  ? ltf('io.doneNothing', { name })
                  : ltf('io.done', {
                      name,
                      added: res.added,
                      changed: res.changed,
                      cleared: res.cleared,
                    }),
            );
          }}
        />
      ) : null}
      {removing ? (
        <DeleteLanguageDialog
          item={removing}
          canHide={!!saved && saved.langs.includes(removing.code) && saved.langs.length > 1}
          busy={removeBusy}
          error={removeError}
          onCancel={() => setRemoving(null)}
          onDelete={() => void remove(removing)}
          onHide={() => void hideInstead(removing)}
        />
      ) : null}
    </section>
  );
}

interface RowProps {
  item: LanguageListItem;
  /** 1-based position in the rotation; 0 = not shown. */
  pos: number;
  count: number;
  canManage: boolean;
  /** Changed in the draft, not saved yet. */
  pending: boolean;
  invalid: boolean;
  setBox: (el: HTMLInputElement | null) => void;
  setMove: (dir: 'up' | 'down', el: HTMLButtonElement | null) => void;
  onToggle: (on: boolean) => void;
  onMove: (dir: 'up' | 'down') => void;
  exporting: boolean;
  onExport: () => void;
  onDelete: () => void;
}

function LanguageRow({
  item: l,
  pos,
  count,
  canManage,
  pending,
  invalid,
  setBox,
  setMove,
  onToggle,
  onMove,
  exporting,
  onExport,
  onDelete,
}: RowProps) {
  const on = pos > 0;
  const empty = hasNoTranslations(l);
  const emptyId = `lang-${l.code}-empty`;
  const name = (
    <>
      <span lang={l.code} className={styles.langName}>
        {l.name}
      </span>{' '}
      <span className={styles.code}>({l.code})</span>
    </>
  );
  return (
    <li className={`${styles.item} ${on ? styles.itemOn : ''}`} data-code={l.code}>
      <div className={styles.itemHead}>
        {canManage ? (
          <label className={styles.check}>
            <input
              type="checkbox"
              data-code={l.code}
              checked={on}
              aria-invalid={invalid ? 'true' : undefined}
              aria-describedby={empty ? emptyId : undefined}
              ref={setBox}
              onChange={(e) => onToggle(e.target.checked)}
            />
            <span>{name}</span>
          </label>
        ) : (
          <span className={styles.check}>
            <span>{name}</span>
          </span>
        )}
        <span className={styles.chips}>
          {l.builtin ? <span className={styles.chip}>{lt('list.builtin')}</span> : null}
          {l.inRotation ? (
            <span className={`${styles.chip} ${styles.chipOn}`}>{lt('list.inRotation')}</span>
          ) : null}
          {pending ? (
            <span className={`${styles.chip} ${styles.chipPending}`}>
              <span aria-hidden="true">●</span>
              {lt('list.pending')}
            </span>
          ) : null}
          {empty ? (
            <span className={`${styles.chip} ${styles.chipWarn}`}>
              <span aria-hidden="true">⚠ </span>
              {lt('list.noTranslations')}
            </span>
          ) : null}
        </span>
        {on ? (
          <span className={styles.order}>
            <span className={styles.pos}>
              <span className="sr-only">{ltf('rotation.positionLabel', { n: pos })}</span>
              <span aria-hidden="true">{pos}</span>
            </span>
            {canManage && count > 1 ? (
              <span className={styles.moves}>
                <button
                  type="button"
                  className={styles.move}
                  aria-label={ltf('rotation.moveUp', { name: l.name })}
                  disabled={pos === 1}
                  ref={(el) => setMove('up', el)}
                  onClick={() => onMove('up')}
                >
                  <span aria-hidden="true">↑</span>
                </button>
                <button
                  type="button"
                  className={styles.move}
                  aria-label={ltf('rotation.moveDown', { name: l.name })}
                  disabled={pos === count}
                  ref={(el) => setMove('down', el)}
                  onClick={() => onMove('down')}
                >
                  <span aria-hidden="true">↓</span>
                </button>
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {empty ? (
        <p id={emptyId} className={styles.emptyHint}>
          {lt('list.noTranslationsHint')}
        </p>
      ) : null}
      <div className={styles.itemBody}>
        <span className={styles.stats}>
          <Stat label={lt('list.colStrings')} {...l.strings} />
          <Stat label={lt('list.colDoctors')} {...l.doctors} />
          <Stat label={lt('list.colFloors')} {...l.floors} />
        </span>
        <span className={styles.rowActions}>
          {l.code === 'uk' ? null : (
            <a
              className={styles.linkBtn}
              href={`#/languages/${encodeURIComponent(l.code)}`}
              aria-label={ltf('list.editLabel', { name: l.name })}
            >
              {lt('list.edit')}
            </a>
          )}
          {canManage ? (
            <button
              type="button"
              className={schedule.btn}
              aria-label={ltf('io.exportLabel', { name: l.name })}
              aria-disabled={exporting || undefined}
              onClick={() => {
                if (!exporting) onExport();
              }}
            >
              {exporting ? lt('io.exporting') : lt('io.exportButton')}
            </button>
          ) : null}
          {canManage && !l.builtin ? (
            <button
              type="button"
              className={`${schedule.btn} ${schedule.danger}`}
              aria-label={ltf('list.removeLabel', { name: l.name })}
              onClick={onDelete}
            >
              {lt('list.remove')}
            </button>
          ) : null}
        </span>
      </div>
      {l.code === 'uk' ? <p className={styles.ukNote}>{lt('list.ukFixed')}</p> : null}
    </li>
  );
}
