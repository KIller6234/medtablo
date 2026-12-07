import { transliterateName } from '@medtablo/shared';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import schedule from '../schedule/Schedule.module.css';
import { normText } from './drafts.js';
import { FIELD_MAX } from './validation.js';
import type { DoctorToolbarApi } from './DoctorsEditor.js';
import { lt, ltf } from './messages.js';
import styles from './Editor.module.css';

/**
 * "Транслітерувати всіх" (task 4.4, ADR 0011 amendment): fills the EMPTY "ПІБ" drafts of every doctor
 * with the КМУ № 55 Latin form of the Ukrainian name, through `fillDrafts`. Never the specialty or the
 * note, never over a text that is already there, nothing is saved (the user reviews and presses Save).
 * Two steps: the button shows how many will be filled, "Заповнити" does it.
 */
export function TranslitButton({ canEdit, rows, drafts, fillDrafts }: DoctorToolbarApi) {
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState('');
  const mainRef = useRef<HTMLButtonElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const confirmId = useId();

  // One predicate for the question and the fill: the same rows are counted and written.
  const plan = useMemo(() => {
    const fill: Record<string, { name: string }> = {};
    let total = 0;
    let tooLong = 0;
    let empty = 0; // nothing left to fill because the Latin form is empty (only ь, ъ, ...)
    for (const r of rows) {
      if (normText(r.base.name ?? '') === '') continue;
      total += 1;
      if (normText(drafts.get(r.id)?.name ?? r.own.name ?? '') !== '') continue;
      const latin = transliterateName(r.base.name ?? '');
      if (latin === '') empty += 1;
      else if (latin.length > FIELD_MAX.doctor.name!)
        tooLong += 1; // never cut a name
      else fill[r.id] = { name: latin };
    }
    return { fill, n: Object.keys(fill).length, total, tooLong, empty };
  }, [rows, drafts]);
  const { n, total } = plan;

  // Nothing left to fill (e.g. the user filled all): the question is moot.
  useEffect(() => {
    if (asking && n === 0) setAsking(false);
  }, [asking, n]);
  useEffect(() => {
    if (asking) applyRef.current?.focus();
  }, [asking]);

  if (!canEdit) return null;

  const unfillable = plan.tooLong + plan.empty;
  const reason =
    total === 0
      ? lt('translit.noDoctors')
      : n > 0
        ? ''
        : unfillable > 0
          ? lt('translit.nothingLeft')
          : lt('translit.nothing');

  function apply() {
    const out = fillDrafts(plan.fill);
    setAsking(false);
    const skipped = total - out.filled;
    setResult(
      plan.tooLong > 0
        ? ltf('translit.doneLong', { filled: out.filled, skipped, long: plan.tooLong })
        : ltf('translit.done', { filled: out.filled, skipped }),
    );
    mainRef.current?.focus();
  }

  return (
    <div
      className={styles.translit}
      role="group"
      aria-label={lt('translit.group')}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && asking) {
          e.stopPropagation();
          setAsking(false);
          mainRef.current?.focus();
        }
      }}
    >
      <button
        ref={mainRef}
        type="button"
        className={schedule.btn}
        aria-disabled={reason ? 'true' : undefined}
        aria-describedby={hintId}
        aria-expanded={reason ? undefined : asking}
        onClick={() => {
          if (reason) return; // the reason is the hint, read with the button
          setResult('');
          setAsking(true);
        }}
      >
        {lt('translit.button')}
      </button>
      {asking ? (
        <>
          <span id={confirmId}>
            {ltf('translit.confirm', { n, total })}
            {plan.tooLong > 0 ? ` ${ltf('translit.confirmLong', { k: plan.tooLong })}` : ''}
          </span>
          <button
            ref={applyRef}
            type="button"
            className={schedule.btn}
            aria-describedby={confirmId}
            onClick={apply}
          >
            {lt('translit.apply')}
          </button>
          <button
            type="button"
            className={schedule.btn}
            onClick={() => {
              setAsking(false);
              mainRef.current?.focus();
            }}
          >
            {lt('translit.cancel')}
          </button>
        </>
      ) : null}
      <p id={hintId} className={styles.translitHint}>
        {reason || lt('translit.hint')}
      </p>
      <p role="status" className={asking ? 'sr-only' : styles.translitHint}>
        {result}
      </p>
    </div>
  );
}
