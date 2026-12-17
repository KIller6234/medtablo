// СА-13: the platform journal, owner only, read only; the CSV of the applied filters can be downloaded.
import { useState, type FormEvent } from 'react';
import { journalOptions, listJournal, type JournalRow } from '../../api/journal.js';
import { t } from '../../i18n/uk.js';
import { goTo, useFilters } from '../../ui/filters.js';
import { Pager } from '../../ui/Pager.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { Field, LoadState, TableBox } from '../clients/parts.js';
import { ExportButton } from './ExportButton.js';
import { actionName, Values } from './values.js';

const FILTERS = ['from', 'to', 'actor', 'action', 'client', 'actorType'] as const;
type Filters = Record<(typeof FILTERS)[number], string>;
type Options = Awaited<ReturnType<typeof journalOptions>>;
/** `client` rows are in the journal only when made in a support session. */
const ACTOR_TYPES = ['platform', 'partner', 'client'] as const;

/** Only the filters: the file has no pages. */
function appliedFilters(params: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const key of FILTERS) {
    const value = params.get(key);
    if (value) out.set(key, value);
  }
  return out;
}

export function JournalPage() {
  const { query, params } = useFilters(FILTERS);
  const options = useLoad('options', journalOptions);
  const list = useLoad(params.toString(), (signal) => listJournal(params, signal));

  return (
    <section className={styles.stack}>
      {options.data ? (
        <FilterForm key={query} initial={params} options={options.data} />
      ) : (
        <LoadState error={options.error} retry={options.reload} />
      )}
      {list.data ? (
        <>
          <ExportButton filters={appliedFilters(params)} />
          <Pager section="journal" params={params} list={list.data} />
          <Results items={list.data.items} />
        </>
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
    </section>
  );
}

function FilterForm({ initial, options }: { initial: URLSearchParams; options: Options }) {
  const [values, setValues] = useState<Filters>(
    () => Object.fromEntries(FILTERS.map((k) => [k, initial.get(k) ?? ''])) as Filters,
  );
  const [badPeriod, setBadPeriod] = useState(false);
  const bind = (key: keyof Filters) => ({
    value: values[key],
    onChange: (e: { target: { value: string } }) =>
      setValues((v) => ({ ...v, [key]: e.target.value })),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const bad = Boolean(values.from && values.to && values.from > values.to);
    setBadPeriod(bad);
    if (bad) return;
    const params = new URLSearchParams();
    for (const key of FILTERS) if (values[key].trim()) params.set(key, values[key].trim());
    goTo('journal', params);
  }

  return (
    <form role="search" className={styles.filters} onSubmit={submit} noValidate>
      <Field label={t('journal.from')}>
        {(a) => <input {...a} type="date" {...bind('from')} />}
      </Field>
      <Field label={t('journal.to')}>
        {(a) => <input {...a} type="date" aria-invalid={badPeriod || undefined} {...bind('to')} />}
      </Field>
      <Field label={t('journal.actor')}>
        {(a) => <input {...a} type="search" maxLength={254} {...bind('actor')} />}
      </Field>
      <Field label={t('journal.action')}>
        {(a) => (
          <select {...a} {...bind('action')}>
            <option value="">{t('clients.list.any')}</option>
            {options.actions.map((action) => (
              <option key={action} value={action}>
                {actionName(action)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t('journal.client')}>
        {(a) => (
          <select {...a} {...bind('client')}>
            <option value="">{t('clients.list.any')}</option>
            {options.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t('journal.actorType')}>
        {(a) => (
          <select {...a} {...bind('actorType')}>
            <option value="">{t('clients.list.any')}</option>
            {ACTOR_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`journal.type.${type}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <button type="submit" className={styles.primary}>
        {t('clients.list.find')}
      </button>
      <a className={styles.ghost} href="#/journal">
        {t('clients.list.reset')}
      </a>
      {badPeriod ? (
        <p role="alert" className={styles.error}>
          {t('journal.badPeriod')}
        </p>
      ) : null}
    </form>
  );
}

function Results({ items }: { items: JournalRow[] }) {
  if (items.length === 0) return <p className={styles.empty}>{t('journal.empty')}</p>;
  const dash = t('clients.field.notSet');
  return (
    <TableBox label={t('journal.title')} cards>
      <thead>
        <tr>
          {(['when', 'who', 'action', 'client', 'reason', 'changes'] as const).map((key) => (
            <th key={key} scope="col">
              {t(`journal.${key}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((r) => (
          <tr key={r.id}>
            <td>{formatInstant(r.at)}</td>
            <td>
              {r.actor}
              <div className={styles.hint}>{t(`journal.type.${r.actorType}`)}</div>
              {r.impersonatedBy ? (
                <div>
                  <span className={styles.badge}>
                    {t('journal.impersonated')}: {r.impersonatedBy}
                  </span>
                </div>
              ) : null}
            </td>
            <th scope="row">{actionName(r.action, r.impersonatedBy !== null)}</th>
            <td className={styles.wide}>
              {r.client ? (
                <a
                  className={styles.clamp}
                  href={`#/clients/${encodeURIComponent(r.client.id)}`}
                  title={r.client.name}
                >
                  {r.client.name}
                </a>
              ) : (
                dash
              )}
            </td>
            <td className={styles.note}>{r.reason ?? dash}</td>
            <td>
              <Changes row={r} />
            </td>
          </tr>
        ))}
      </tbody>
    </TableBox>
  );
}

function Changes({ row }: { row: JournalRow }) {
  const parts = (['before', 'after', 'details'] as const).filter((key) => row[key]);
  if (parts.length === 0) return <>{t('clients.field.notSet')}</>;
  return (
    <details className={styles.details}>
      <summary
        aria-label={`${t('journal.show')}: ${actionName(row.action, row.impersonatedBy !== null)}`}
      >
        {t('journal.show')}
      </summary>
      {parts.map((key) => (
        <div key={key}>
          <strong>{t(`journal.${key}`)}</strong>
          <Values values={row[key]!} />
        </div>
      ))}
    </details>
  );
}
