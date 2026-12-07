import { useEffect, useId, useState, type ReactNode } from 'react';
import { lt, ltf } from './messages.js';
import styles from './Editor.module.css';

interface Props {
  query: string;
  onQuery: (v: string) => void;
  only: boolean;
  onOnly: (v: boolean) => void;
  /** Untranslated / all: the visible chip. */
  missing: number;
  total: number;
  /** "Показано N з M": read by screen readers when it changes. */
  result: string;
  searchPlaceholder: string;
  /** Extra filters before the search (the floor select). */
  before?: ReactNode;
  /** Extra tools after the chip (the 4.4 slot). */
  after?: ReactNode;
}

/** The live count waits until typing pauses, so a screen reader is not flooded per keystroke. */
export const COUNT_DELAY_MS = 500;

function useSettled(text: string): string {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setShown(text), COUNT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return shown;
}

/** One row: [extra] search | "only untranslated" | "Не перекладено (у збереженому): N з M" chip. */
export function FilterBar(p: Props) {
  const result = useSettled(p.result);
  const searchId = useId();
  const onlyId = useId();
  return (
    <div className={styles.filters}>
      {p.before}
      <div className={styles.filterField}>
        <label htmlFor={searchId}>{lt('filter.search')}</label>
        <input
          id={searchId}
          type="search"
          value={p.query}
          placeholder={p.searchPlaceholder}
          autoComplete="off"
          onChange={(e) => p.onQuery(e.target.value)}
        />
      </div>
      <label className={styles.checkLabel} htmlFor={onlyId}>
        <input
          id={onlyId}
          type="checkbox"
          checked={p.only}
          onChange={(e) => p.onOnly(e.target.checked)}
        />
        {lt('filter.untranslated')}
      </label>
      <span className={`${styles.chip} ${p.missing > 0 ? styles.chipWarn : styles.chipOk}`}>
        {ltf('filter.missingChip', { n: p.missing, total: p.total })}
      </span>
      <p role="status" className="sr-only">
        {result}
      </p>
      {p.after}
    </div>
  );
}
