// ДП-8: extend the access of the selected clients. Two steps in one dialog: the form with the list
// to confirm, then the result of every client (a part of them may be skipped, with the reason).
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { bulkExtend, type BulkOutcome } from '../../api/clients.js';
import { clients as strings } from '../../i18n/clients.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { formatDay } from './format.js';
import { errorText } from './hooks.js';
import { Field, focusInvalid, TableBox } from './parts.js';

const PERIODS = [1, 3, 6, 12] as const;
type Period = (typeof PERIODS)[number] | 'custom';

const reasonText = (code: string): string =>
  (strings.bulk.reason as Record<string, string>)[code] ?? code;

export interface Picked {
  id: string;
  name: string;
}

export function BulkExtendDialog({
  clients: given,
  products,
  today,
  onDone,
  onClose,
}: {
  clients: Picked[];
  products: { code: string; name: string }[];
  today: string;
  /** Called once the server has answered, so the list can reload. */
  onDone: () => void;
  onClose: () => void;
}) {
  // The list is fixed at opening: the parent clears its selection once the answer comes.
  const [clients] = useState(given);
  const ref = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const opener = useRef(document.activeElement);
  // The id of the attempt. The same form sent again (a retry after a broken connection) keeps it, so
  // the server only finishes what is left; once the operator changes the form after a failure it is
  // a different request and gets a new id (the server would call it "already done" otherwise).
  const attempt = useRef<{ id: string; form: string }>({ id: crypto.randomUUID(), form: '' });
  const titleId = useId();
  const [product, setProduct] = useState(products[0]?.code ?? 'medical');
  const [period, setPeriod] = useState<Period>(1);
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const [includeTrial, setIncludeTrial] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [bad, setBad] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<BulkOutcome | null>(null);

  useEffect(() => {
    const dialog = ref.current!;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.querySelector<HTMLElement>('select, input, textarea')?.focus();
    const previous = opener.current;
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setFailure(null);
    const wrong: string[] = [];
    if (period === 'custom' && !(until >= today)) wrong.push('until');
    if (!reason.trim()) wrong.push('reason');
    if (!confirmed) wrong.push('confirm');
    setBad(wrong);
    if (wrong.length > 0) return focusInvalid(form.current);
    const sig = JSON.stringify([product, period, until, includeTrial, reason.trim()]);
    if (attempt.current.form !== '' && attempt.current.form !== sig) {
      attempt.current = { id: crypto.randomUUID(), form: sig };
    }
    attempt.current.form = sig;
    setPending(true);
    try {
      const result = await bulkExtend({
        requestId: attempt.current.id,
        clientIds: clients.map((c) => c.id),
        productCode: product,
        ...(period === 'custom' ? { until } : { months: period }),
        includeTrial,
        reason: reason.trim(),
      });
      setOutcome(result);
      onDone();
    } catch (err) {
      setFailure(`${errorText(err)} ${t('clients.bulk.partialFailure')}`);
    } finally {
      setPending(false);
    }
  }

  const nameOf = (id: string) => clients.find((c) => c.id === id)?.name ?? id;

  return (
    <dialog
      ref={ref}
      className={`${styles.dialog} ${styles.wide}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        // The request is on its way: closing now would hide its result.
        if (!pending) onClose();
      }}
    >
      {outcome ? (
        <div className={styles.stack}>
          <h3 id={titleId}>{t('clients.bulk.resultTitle')}</h3>
          <p role="status">
            {t('clients.bulk.summary')}: {outcome.ok}, {t('clients.bulk.skippedWord')}:{' '}
            {outcome.skipped}
          </p>
          <TableBox label={t('clients.bulk.resultTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('clients.bulk.colClient')}</th>
                <th scope="col">{t('clients.bulk.colResult')}</th>
              </tr>
            </thead>
            <tbody>
              {outcome.results.map((r) => (
                <tr key={r.clientId} data-result={r.status}>
                  <th scope="row">{nameOf(r.clientId)}</th>
                  <td>
                    {r.status === 'ok'
                      ? `${t('clients.bulk.ok')} ${formatDay(r.endsOn)}`
                      : `${t('clients.bulk.skipped')}: ${reasonText(r.code)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
          <div className={styles.row}>
            <button type="button" className={styles.primary} autoFocus onClick={onClose}>
              {t('clients.bulk.close')}
            </button>
          </div>
        </div>
      ) : (
        <form ref={form} onSubmit={(e) => void submit(e)} noValidate className={styles.stack}>
          <h3 id={titleId}>{t('clients.bulk.title')}</h3>
          <Field label={t('clients.bulk.product')}>
            {(a) => (
              <select {...a} value={product} onChange={(e) => setProduct(e.target.value)}>
                {products.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <fieldset>
            <legend>{t('clients.extend.period')}</legend>
            {[...PERIODS, 'custom' as const].map((p) => (
              <label key={p} className={styles.check}>
                <input
                  type="radio"
                  name="bulk-period"
                  checked={period === p}
                  onChange={() => setPeriod(p)}
                />
                {t(p === 'custom' ? 'clients.extend.custom' : `clients.extend.m${p}`)}
              </label>
            ))}
          </fieldset>
          {period === 'custom' ? (
            <Field
              label={t('clients.extend.date')}
              error={bad.includes('until') ? t('clients.error.date') : undefined}
            >
              {(a) => (
                <input
                  {...a}
                  type="date"
                  min={today}
                  value={until}
                  onChange={(e) => setUntil(e.target.value)}
                />
              )}
            </Field>
          ) : null}
          <Field
            label={t('clients.field.comment')}
            error={bad.includes('reason') ? t('clients.error.comment') : undefined}
          >
            {(a) => (
              <textarea
                {...a}
                rows={2}
                maxLength={500}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
          </Field>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={includeTrial}
              aria-describedby={`${titleId}-trial`}
              onChange={(e) => setIncludeTrial(e.target.checked)}
            />
            {t('clients.bulk.includeTrial')}
          </label>
          <p id={`${titleId}-trial`} className={styles.hint}>
            {t('clients.bulk.includeTrialHint')}
          </p>
          <p className={styles.hint}>{t('clients.bulk.trialWarning')}</p>
          <section aria-label={t('clients.bulk.list')}>
            <p>
              {t('clients.bulk.list')}: {clients.length}
            </p>
            <ul className={styles.pickList} tabIndex={0}>
              {clients.map((c) => (
                <li key={c.id}>{c.name}</li>
              ))}
            </ul>
          </section>
          <Field
            label={t('clients.bulk.confirm')}
            error={bad.includes('confirm') ? t('clients.bulk.confirmMissing') : undefined}
          >
            {(a) => (
              <input
                {...a}
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
            )}
          </Field>
          {failure ? (
            <p role="alert" className={styles.error}>
              {failure}
            </p>
          ) : null}
          <div className={styles.row}>
            <button type="submit" className={styles.primary} aria-disabled={pending}>
              {pending ? t('clients.bulk.pending') : t('clients.bulk.submit')}
            </button>
            <button
              type="button"
              className={styles.button}
              aria-disabled={pending}
              onClick={() => {
                if (!pending) onClose();
              }}
            >
              {t('clients.dialog.cancel')}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
