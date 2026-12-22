import { useId, useRef, useState, type RefObject } from 'react';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { sizeText } from './files.js';
import own from './support.module.css';

/**
 * Files of an answer: a native input and a list with a remove button for each. While the answer is sent
 * `busy` is told with aria-disabled (the focus stays where it is) and every handler ignores the action.
 */
export function FilePicker({
  files,
  onChange,
  busy,
  error,
  errorId,
  inputRef,
}: {
  files: readonly File[];
  onChange: (files: File[]) => void;
  busy: boolean;
  error?: string | undefined;
  errorId: string;
  inputRef: RefObject<HTMLInputElement>;
}) {
  const id = useId();
  const [announce, setAnnounce] = useState('');
  const chosen = useRef<HTMLHeadingElement>(null);
  const described = [`${id}-hint`, error ? errorId : ''].filter(Boolean).join(' ');
  return (
    <div className={styles.field}>
      <label htmlFor={`${id}-files`}>{t('support.reply.files')}</label>
      <input
        id={`${id}-files`}
        ref={inputRef}
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,.webp,.pdf"
        aria-disabled={busy || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={described}
        onClick={(e) => {
          if (busy) e.preventDefault();
        }}
        onChange={(e) => {
          if (busy) return;
          const added = Array.from(e.target.files ?? []);
          onChange([...files, ...added]);
          setAnnounce(
            added.length > 0
              ? t('support.reply.filesAdded').replace('{n}', String(added.length))
              : '',
          );
          e.target.value = '';
        }}
      />
      <span id={`${id}-hint`} className={styles.hint}>
        {t('support.reply.filesHint')}
      </span>
      <p role="status" className={own.srOnly}>
        {announce}
      </p>
      {files.length > 0 ? (
        <>
          <h4 ref={chosen} id={`${id}-chosen`} className={own.filesTitle}>
            {t('support.reply.filesChosen').replace('{n}', String(files.length))}
          </h4>
          <ul className={own.files} aria-labelledby={`${id}-chosen`}>
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className={own.chip}>
                <span>
                  {f.name} ({sizeText(f.size)})
                </span>
                <button
                  type="button"
                  aria-disabled={busy || undefined}
                  aria-label={t('support.reply.removeFile').replace('{name}', () => f.name)}
                  onClick={() => {
                    if (busy) return;
                    onChange(files.filter((_, at) => at !== i));
                    setAnnounce(t('support.reply.filesRemoved').replace('{name}', () => f.name));
                    inputRef.current?.focus();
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
