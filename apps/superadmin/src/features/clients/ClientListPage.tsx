import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  BULK_EXTEND_MAX,
  formOptions,
  listClients,
  STATUSES,
  type ClientList,
  type Status,
} from '../../api/clients.js';
import { t } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { clearFlash, peekFlash } from './flash.js';
import { formatDay } from './format.js';
import { useHeadingFocus, useLoad, usePageTitle } from './hooks.js';
import { ImpersonateDialog } from './dialogs.js';
import { LoadState, TableBox } from './parts.js';
import { useCanImpersonate, useIsOwner } from '../../app/AuthProvider.js';
import { BulkExtendDialog } from './BulkExtend.js';
import { PageButtons } from '../../ui/Pager.js';
import { usePartnerOptions } from '../partners/usePartnerOptions.js';

const FILTERS = ['search', 'product', 'status', 'region', 'partner'] as const;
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
  // A new filter starts a new selection: what was ticked under other conditions is not carried over.
  const filterKey = FILTERS.map((k) => params.get(k) ?? '').join('\u0000');
  const options = useLoad('options', formOptions);
  const list = useLoad(params.toString(), (signal) => listClients(params, signal));
  // Turning a page keeps the old rows (and the focus on the pager) until the new ones come; a new
  // filter starts clean.
  const last = useRef<{ filterKey: string; data: ClientList } | null>(null);
  if (list.data) last.current = { filterKey, data: list.data };
  const shown =
    list.data ?? (last.current?.filterKey === filterKey ? last.current.data : undefined);
  const heading = useHeadingFocus(focus);
  usePageTitle(t('sections.clients'));
  const [notice] = useState(peekFlash);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    clearFlash();
    noticeRef.current?.focus();
  }, []);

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
      {notice ? (
        <p ref={noticeRef} tabIndex={-1} role="status" className={styles.notice}>
          {notice}
        </p>
      ) : null}
      {options.data ? (
        <FilterForm key={query} initial={given} options={options.data} />
      ) : (
        <LoadState error={options.error} retry={options.reload} />
      )}
      {shown && list.error ? <LoadState error={list.error} retry={list.reload} /> : null}
      {shown && options.data ? (
        <Results
          key={filterKey}
          list={shown}
          options={options.data}
          params={params}
          reload={list.reload}
        />
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
    </section>
  );
}

type Options = Awaited<ReturnType<typeof formOptions>>;

function FilterForm({ initial, options }: { initial: URLSearchParams; options: Options }) {
  const partners = usePartnerOptions();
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
      <label>
        {t('clients.list.partner')}
        <select value={values.partner} onChange={set('partner')}>
          <option value="">{t('clients.list.any')}</option>
          <option value="none">{t('clients.list.noPartner')}</option>
          {partners.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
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
  reload,
}: {
  list: ClientList;
  options: Options;
  params: URLSearchParams;
  reload: () => void;
}) {
  const productName = (code: string) => options.products.find((p) => p.code === code)?.name ?? code;
  const canImpersonate = useCanImpersonate();
  const [entering, setEntering] = useState<ClientList['items'][number] | null>(null);
  const [notice, setNotice] = useState('');
  const isOwner = useIsOwner();
  // The chosen clients stay chosen while the pages of the list are turned.
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const [bulk, setBulk] = useState(false);
  const toggle = (id: string, name: string, on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      if (on) next.set(id, name);
      else next.delete(id);
      return next;
    });
  const allOnPage = list.items.length > 0 && list.items.every((c) => picked.has(c.id));
  const toggleAll = (on: boolean) =>
    setPicked((m) => {
      const next = new Map(m);
      for (const c of list.items) {
        if (!on) next.delete(c.id);
        else if (next.size < BULK_EXTEND_MAX) next.set(c.id, c.name);
      }
      return next;
    });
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
      {isOwner ? (
        <div className={styles.bulkBar}>
          <button
            type="button"
            className={styles.primary}
            aria-disabled={picked.size === 0}
            data-unavailable={picked.size === 0 || undefined}
            onClick={() => {
              if (picked.size > 0) setBulk(true);
            }}
          >
            {t('clients.bulk.button')}
            {picked.size > 0 ? ` (${picked.size})` : ''}
          </button>
          {picked.size > 0 ? (
            <button type="button" className={styles.button} onClick={() => setPicked(new Map())}>
              {t('clients.bulk.clear')}
            </button>
          ) : null}
          <span role="status">
            {t('clients.bulk.count')}: {picked.size}
            {picked.size >= BULK_EXTEND_MAX ? `. ${t('clients.bulk.limit')}` : ''}
          </span>
          <span className={styles.hint}>{t('clients.bulk.filterHint')}</span>
        </div>
      ) : null}
      {list.items.length === 0 ? (
        <p className={styles.empty}>{t('clients.list.empty')}</p>
      ) : (
        <TableBox label={t('clients.list.title')} cards>
          <thead>
            <tr>
              {isOwner ? (
                <th scope="col" data-tick>
                  <label className={styles.tickLabel}>
                    <input
                      type="checkbox"
                      className={styles.tick}
                      aria-label={t('clients.bulk.selectAll')}
                      checked={allOnPage}
                      onChange={(e) => toggleAll(e.target.checked)}
                    />
                    <span className={styles.tickText} aria-hidden="true">
                      {t('clients.bulk.selectAll')}
                    </span>
                  </label>
                </th>
              ) : null}
              {(['name', 'edrpou', 'region', 'partner', 'screens', 'accesses'] as const).map(
                (key) => (
                  <th key={key} scope="col">
                    {t(`clients.field.${key}`)}
                  </th>
                ),
              )}
              {canImpersonate ? <th scope="col">{t('clients.field.actions')}</th> : null}
            </tr>
          </thead>
          <tbody>
            {list.items.map((c) => (
              <tr key={c.id} className={styles.clickable}>
                {isOwner ? (
                  <td className={styles.tickCell}>
                    <label className={styles.tickLabel}>
                      <input
                        type="checkbox"
                        className={styles.tick}
                        aria-label={`${t('clients.bulk.selectOne')}: ${c.name}`}
                        checked={picked.has(c.id)}
                        disabled={!picked.has(c.id) && picked.size >= BULK_EXTEND_MAX}
                        onChange={(e) => toggle(c.id, c.name, e.target.checked)}
                      />
                    </label>
                  </td>
                ) : null}
                <th scope="row">
                  <a
                    className={`${styles.rowLink} ${styles.clamp}`}
                    href={`#/clients/${encodeURIComponent(c.id)}`}
                    title={c.name}
                  >
                    {c.name}
                  </a>
                </th>
                <td className={styles.nowrap}>{c.edrpou ?? t('clients.field.notSet')}</td>
                <td>{options.regions[c.region]}</td>
                <td>{c.partner?.name ?? t('clients.field.notSet')}</td>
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
      {bulk ? (
        <BulkExtendDialog
          clients={[...picked].map(([id, name]) => ({ id, name }))}
          products={options.products}
          today={options.today}
          onDone={() => {
            setPicked(new Map());
            reload();
          }}
          onClose={() => setBulk(false)}
        />
      ) : null}
      {entering ? (
        <ImpersonateDialog
          client={entering}
          onDone={(message = '') => setNotice(message)}
          onClose={() => setEntering(null)}
        />
      ) : null}
      {pages > 1 || list.page > 1 ? (
        <div className={styles.row}>
          <PageButtons page={list.page} pages={pages} onGo={go} />
        </div>
      ) : null}
    </>
  );
}
