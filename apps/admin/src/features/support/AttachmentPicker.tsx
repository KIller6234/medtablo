import { useId, useRef, useState, type RefObject } from 'react';
import { t, tf } from '../../i18n/uk.js';
import widget from '../widget/Widget.module.css';
import schedule from '../schedule/Schedule.module.css';
import { ACCEPT, sizeText } from './files.js';
import styles from './Support.module.css';

/**
 * Chosen files of a message: a native file input, the list with a remove button for each.
 * `busy` is announced with aria-disabled (the controls stay reachable by keyboard and the focus is not
 * thrown away while a message is being sent); every handler ignores the action meanwhile.
 */
export function AttachmentPicker({
  files,
  onChange,
  busy,
  error,
  errorId,
  inputRef,
}: {
  files: readonly File[];
  onChange: (files: File[]) => void;
  busy?: boolean;
  /** The problem with the chosen files, bound to the input with aria-describedby. */
  error?: string | undefined;
  errorId?: string;
  inputRef?: RefObject<HTMLInputElement>;
}) {
  const id = useId();
  const own = useRef<HTMLInputElement>(null);
  const input = inputRef ?? own;
  const [announce, setAnnounce] = useState('');
  const describedBy = [`${id}-hint`, error && errorId ? errorId : ''].filter(Boolean).join(' ');
  return (
    <div className={widget.field}>
      <label htmlFor={id}>{t('support.form.files')}</label>
      <input
        id={id}
        ref={input}
        type="file"
        multiple
        accept={ACCEPT}
        aria-disabled={busy || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onClick={(e) => {
          if (busy) e.preventDefault();
        }}
        onChange={(e) => {
          if (busy) return;
          const added = Array.from(e.target.files ?? []);
          // The same file may be chosen again after it was removed.
          onChange([...files, ...added]);
          setAnnounce(added.length > 0 ? tf('support.form.filesAdded', { n: added.length }) : '');
          e.target.value = '';
        }}
      />
      <small id={`${id}-hint`} className={schedule.muted}>
        {t('support.form.filesHint')}
      </small>
      <p role="status" className="sr-only">
        {announce}
      </p>
      {files.length > 0 ? (
        <>
          <h3 id={`${id}-chosen`} className={styles.filesTitle}>
            {tf('support.form.filesChosen', { n: files.length })}
          </h3>
          <ul className={styles.files} aria-labelledby={`${id}-chosen`}>
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className={styles.chip}>
                <span>
                  {f.name} ({sizeText(f.size)})
                </span>
                <button
                  type="button"
                  aria-disabled={busy || undefined}
                  aria-label={tf('support.form.removeFile', { name: f.name })}
                  onClick={() => {
                    if (busy) return;
                    onChange(files.filter((_, at) => at !== i));
                    setAnnounce(tf('support.form.filesRemoved', { name: f.name }));
                    input.current?.focus();
                  }}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
