import { useState, type FormEvent } from 'react';
import {
  formOptions,
  listClients,
  STATUSES,
  type ClientList,
  type Status,
} from '../../api/clients.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { formatDay } from './format.js';
import { useHeadingFocus, useLoad, usePageTitle } from './hooks.js';
import { ImpersonateDialog } from './dialogs.js';
import { LoadState, TableBox } from './parts.js';
import { useCanImpersonate } from '../../app/AuthProvider.js';

const FILTERS = ['search', 'product', 'status', 'region'] as const;
type Filters = Record<(typeof FILTERS)[number], string>;

const hashFor = (params: URLSearchParams) => {
  const text = params.toString();
  return text ? `#/clients?${text}` : '#/clients';
};

export function ClientListPage({ query, focus }: { query: string; focus: boolean }) {
  // Only known filters reach the server, in one fixed order.
  const given = new URLSearchParams(query);
  const params = new URLSearchParams();
  for (const key of [...FILTERS, 'page']) {
    const value = given.get(key);
    if (value) params.set(key, value);
  }
  const options = useLoad('options', formOptions);
  const list = useLoad(params.toString(), (signal) => listClients(params, signal));
  const heading = useHeadingFocus(focus);
  usePageTitle(t('sections.clients'));

  return (
    <section className={styles.stack}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <h2 ref={heading} tabIndex={-1} className={styles.visuallyHidden}>
          {t('clients.list.title')}
        </h2>
        <a className={styles.primary} href="#/clients/new">
          {t('clients.add')}
        </a>
      </div>
      {options.data ? (
        <FilterForm key={query} initial={given} options={options.data} />
      ) : (
        <LoadState error={options.error} retry={options.reload} />
      )}
      {list.data && options.data ? (
        <Results list={list.data} options={options.data} params={params} />
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
    </section>
  );
}

type Options = Awaited<ReturnType<typeof formOptions>>;

function FilterForm({ initial, options }: { initial: URLSearchParams; options: Options }) {
  const [values, setValues] = useState<Filters>(
    () => Object.fromEntries(FILTERS.map((k) => [k, initial.get(k) ?? ''])) as Filters,
  );
  const set = (key: keyof Filters) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams();
    for (const key of FILTERS) if (values[key].trim()) params.set(key, values[key].trim());
    window.location.hash = hashFor(params);
  }

  return (
    <form role="search" className={styles.filters} onSubmit={submit}>
      <label>
        {t('clients.list.search')}
        <input type="search" maxLength={100} value={values.search} onChange={set('search')} />
      </label>
      <label>
        {t('clients.list.product')}
        <select value={values.product} onChange={set('product')}>
          <option value="">{t('clients.list.any')}</option>
          {options.products.map((p) => (
            <option key={p.code} value={p.code}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('clients.list.status')}
        <select value={values.status} onChange={set('status')}>
          <option value="">{t('clients.list.any')}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`clients.status.${s}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('clients.list.region')}
        <select value={values.region} onChange={set('region')}>
          <option value="">{t('clients.list.any')}</option>
          {options.regions.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={styles.primary}>
        {t('clients.list.find')}
      </button>
      <a className={styles.ghost} href="#/clients">
        {t('clients.list.reset')}
      </a>
    </form>
  );
}

function Results({
  list,
  options,
  params,
}: {
  list: ClientList;
  options: Options;
  params: URLSearchParams;
}) {
  const productName = (code: string) => options.products.find((p) => p.code === code)?.name ?? code;
  const canImpersonate = useCanImpersonate();
  const [entering, setEntering] = useState<ClientList['items'][number] | null>(null);
  const [notice, setNotice] = useState('');
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<Status, number>;
  for (const c of list.items) for (const a of c.accesses) counts[a.status] += 1;
  const go = (page: number) => {
    const next = new URLSearchParams(params);
    next.set('page', String(page));
    window.location.hash = hashFor(next);
  };

  return (
    <>
      <p role="status">
        {t('clients.list.shown')}: {list.total}
      </p>
      <p role="status" className={notice ? styles.notice : undefined}>
        {notice}
      </p>
      {list.items.length > 0 ? (
        <ul className={styles.stats} aria-label={t('clients.list.statsLabel')}>
          {STATUSES.map((status) => (
            <li key={status} className={styles.stat} data-status={status}>
              <p className={styles.statLabel}>{t(`clients.status.${status}`)}</p>
              <p className={styles.statValue}>{counts[status]}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {list.items.length === 0 ? (
        <p className={styles.empty}>{t('clients.list.empty')}</p>
      ) : (
        <TableBox label={t('clients.list.title')}>
          <thead>
            <tr>
              {(['name', 'edrpou', 'region', 'screens', 'accesses'] as const).map((key) => (
                <th key={key} scope="col">
                  {t(`clients.field.${key}`)}
                </th>
              ))}
              {canImpersonate ? <th scope="col">{t('clients.field.actions')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {list.items.map((c) => (
              <tr key={c.id} className={styles.clickable}>
                <th scope="row">
                  <a className={styles.rowLink} href={`#/clients/${encodeURIComponent(c.id)}`}>
                    {c.name}
                  </a>
                </th>
                <td className={styles.nowrap}>{c.edrpou ?? t('clients.field.notSet')}</td>
                <td>{options.regions[c.region]}</td>
                <td>{c.screens}</td>
                <td>
                  {c.accesses.length === 0 ? (
                    t('clients.list.noAccess')
                  ) : (
                    <ul className={styles.plain}>
                      {c.accesses.map((a) => (
                        <li key={a.productCode}>
                          {productName(a.productCode)}:{' '}
                          <span className={styles.badge} data-status={a.status}>
                            {t(`clients.status.${a.status}`)}
                          </span>{' '}
                          {a.kind === 'no_subscription' ? (
                            <span className={styles.badge}>
                              {t('clients.access.noSubscription')}
                            </span>
                          ) : (
                            a.endsOn && `${t('clients.field.until')} ${formatDay(a.endsOn)}`
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                {canImpersonate ? (
                  <td>
                    <button
                      type="button"
                      className={styles.button}
                      aria-label={`${t('clients.impersonate.button')}: ${c.name}`}
                      onClick={() => {
                        setNotice('');
                        setEntering(c);
                      }}
                    >
                      {t('clients.impersonate.button')}
                    </button>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
      {entering ? (
        <ImpersonateDialog
          client={entering}
          onDone={(message = '') => setNotice(message)}
          onClose={() => setEntering(null)}
        />
      ) : null}
      {pages > 1 || list.page > 1 ? (
        <div className={styles.row}>
          <button
            type="button"
            className={styles.button}
            disabled={list.page <= 1}
            onClick={() => go(list.page - 1)}
          >
            {t('clients.list.prev')}
          </button>
          <span>
            {t('clients.list.page')} {list.page} / {pages}
          </span>
          <button
            type="button"
            className={styles.button}
            disabled={list.page >= pages}
            onClick={() => go(list.page + 1)}
          >
            {t('clients.list.next')}
          </button>
        </div>
      ) : null}
    </>
  );
}
