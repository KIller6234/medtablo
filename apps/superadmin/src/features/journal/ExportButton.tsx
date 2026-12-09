// «Експорт CSV» (СА-13): the filters that are applied now, the file through fetch with the session
// cookie and a Blob; the result is announced for screen readers.
import { useEffect, useRef, useState } from 'react';
import { exportJournal } from '../../api/journal.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';

type State =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'done'; truncated: boolean }
  | { kind: 'error'; message: string };

function save(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ExportButton({ filters }: { filters: URLSearchParams }) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  // A second click while the file is being made does nothing: aria-disabled keeps the focus.
  const busy = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const key = filters.toString();

  // New filters: the old "downloaded" message is about another file. Leaving the page ends the request.
  useEffect(() => {
    setState({ kind: 'idle' });
    return () => abort.current?.abort();
  }, [key]);

  async function run() {
    if (busy.current) return;
    busy.current = true;
    setState({ kind: 'busy' });
    const controller = new AbortController();
    abort.current = controller;
    try {
      const file = await exportJournal(filters, controller.signal);
      save(file.blob, file.filename);
      setState({ kind: 'done', truncated: file.truncated });
    } catch (e) {
      if (controller.signal.aborted) return;
      setState({ kind: 'error', message: e instanceof Error ? e.message : t('common.error') });
    } finally {
      busy.current = false;
      if (abort.current === controller) abort.current = null;
    }
  }

  const isBusy = state.kind === 'busy';
  return (
    <div className={styles.row}>
      <button
        type="button"
        className={styles.button}
        aria-busy={isBusy}
        aria-disabled={isBusy || undefined}
        onClick={() => void run()}
      >
        {isBusy ? t('journal.export.busy') : t('journal.export.button')}
      </button>
      <span role="status" className={styles.hint}>
        {state.kind === 'done'
          ? state.truncated
            ? t('journal.export.truncated')
            : t('journal.export.done')
          : ''}
      </span>
      {state.kind === 'error' ? (
        <p role="alert" className={styles.error}>
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
