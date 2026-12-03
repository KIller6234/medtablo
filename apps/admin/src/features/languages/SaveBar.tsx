import { useEffect, useId, useRef, type RefObject } from 'react';
import schedule from '../schedule/Schedule.module.css';
import { lt, ltf } from './messages.js';
import type { SaveProblem } from './saveError.js';
import styles from './Editor.module.css';

interface Props {
  changes: number;
  /** Fields with a validation error right now (a note beside the buttons). */
  invalid: number;
  busy: boolean;
  /** After a 429: held back for `Retry-After` seconds. */
  waiting: boolean;
  /** Text of the polite live region (result of the last save or action). */
  status: string;
  problem: SaveProblem | null;
  onDiscard: () => void;
  /** 409: reload the server data and keep the drafts. */
  onReload: () => void;
  reloading: boolean;
  saveRef?: RefObject<HTMLButtonElement>;
}

const GAP = 16;

/**
 * Keeps the focused field of the form above the sticky bar (WCAG 2.4.11): the bar's height is kept in
 * `--save-bar-h` on the form (CSS `scroll-margin-bottom` uses it), and a focus that still lands under
 * the bar scrolls the page by the missing distance (also when the 409 block makes the bar taller).
 */
export function useFocusAboveBar(bar: RefObject<HTMLDivElement | null>, ready: unknown = true) {
  useEffect(() => {
    const el = bar.current;
    const form = el?.closest('form');
    if (!el || !form) return;
    const sync = () => form.style.setProperty('--save-bar-h', `${el.offsetHeight}px`);
    sync();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    ro?.observe(el);
    const fix = (target: Element) => {
      if (getComputedStyle(el).position !== 'sticky' || el.contains(target)) return;
      const top = el.getBoundingClientRect().top;
      const bottom = target.getBoundingClientRect().bottom;
      if (bottom > top - GAP) window.scrollBy(0, bottom - top + GAP);
    };
    // Only keyboard focus is moved: scrolling during a mouse/touch press would move the control
    // away from the pointer and the click would miss it (a checkbox would not toggle).
    let pointerAt = 0;
    const onPointer = () => {
      pointerAt = Date.now();
    };
    const onFocus = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (Date.now() - pointerAt < 500) return;
      fix(target);
      requestAnimationFrame(() => {
        if (document.activeElement === target) fix(target);
      });
    };
    form.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      ro?.disconnect();
      form.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [bar, ready]);
}

/** Sticky bar of an editor tab: save, discard, status (polite) and the last error (alert). */
export function SaveBar({
  changes,
  invalid,
  busy,
  waiting,
  status,
  problem,
  onDiscard,
  onReload,
  reloading,
  saveRef,
}: Props) {
  const idleId = useId();
  const invalidId = useId();
  const bar = useRef<HTMLDivElement>(null);
  useFocusAboveBar(bar);
  const idle = changes === 0 && !busy;
  const described = [idle ? idleId : '', invalid > 0 ? invalidId : ''].filter(Boolean).join(' ');
  return (
    <div ref={bar} className={styles.saveBar} data-save-bar>
      <div className={styles.saveRow}>
        <button
          type="submit"
          ref={saveRef}
          className={schedule.primary}
          aria-disabled={idle || busy || waiting}
          aria-describedby={described || undefined}
        >
          {busy
            ? lt('save.saving')
            : changes > 0
              ? ltf('save.withCount', { n: changes })
              : lt('save.button')}
        </button>
        {changes > 0 && !busy ? (
          <button type="button" className={schedule.btn} onClick={onDiscard}>
            {lt('save.discard')}
          </button>
        ) : null}
        {idle ? (
          <span id={idleId} className={schedule.muted}>
            {lt('save.unchanged')}
          </span>
        ) : null}
        {invalid > 0 ? (
          <span id={invalidId} className={styles.invalidNote}>
            <span aria-hidden="true">⚠</span> {ltf('save.invalid', { n: invalid })}
          </span>
        ) : null}
      </div>
      <p role="status" className={status ? schedule.status : 'sr-only'}>
        {status}
      </p>
      {problem ? (
        <div role="alert" className={styles.problem} data-problem={problem.kind}>
          <p>{problem.message}</p>
          {problem.kind === 'conflict' ? (
            <button
              type="button"
              className={schedule.btn}
              aria-disabled={reloading}
              onClick={() => {
                if (!reloading) onReload();
              }}
            >
              {reloading ? lt('save.reloading') : lt('save.reload')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
