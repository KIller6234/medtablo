import { useState, type FormEvent } from 'react';
import { listPartners } from '../../api/partners.js';
import { t } from '../../i18n/uk.js';
import { PageButtons } from '../../ui/Pager.js';
import styles from '../clients/clients.module.css';
import { useHeadingFocus, useLoad, usePageTitle } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';
import { PartnerFormDialog } from './dialogs.js';
import { formatRate, ShownCount, usage } from './parts.js';

const FILTERS = ['search', 'status'] as const;

export function PartnerList({ query, focus }: { query: string; focus: boolean }) {
  const given = new URLSearchParams(query);
  const params = new URLSearchParams();
  for (const key of [...FILTERS, 'page']) {
    const value = given.get(key);
    if (value) params.set(key, value);
  }
  const load = useLoad(params.toString(), (signal) => listPartners(params, signal));
  // While a new page or filter loads the previous rows stay (marked busy): no blank screen, no lost focus.
  const shown = load.data ?? load.previous;
  const list = { ...load, data: shown };
  const heading = useHeadingFocus(focus);
  usePageTitle(t('sections.partners'));
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState(given.get('search') ?? '');
  const [status, setStatus] = useState(given.get('status') ?? '');

  function submit(e: FormEvent) {
    e.preventDefault();
    const next = new URLSearchParams();
    if (search.trim()) next.set('search', search.trim());
    if (status) next.set('status', status);
    const text = next.toString();
    window.location.hash = text ? `#/partners?${text}` : '#/partners';
  }
  const go = (page: number) => {
    const next = new URLSearchParams(params);
    next.set('page', String(page));
    window.location.hash = `#/partners?${next.toString()}`;
  };

  return (
    <section className={styles.stack}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <h2 ref={heading} tabIndex={-1} className={styles.visuallyHidden}>
          {t('partners.list.title')}
        </h2>
        <a className={styles.ghost} href="#/partners/report">
          {t('partners.list.report')}
        </a>
        <button type="button" className={styles.primary} onClick={() => setCreating(true)}>
          {t('partners.list.add')}
        </button>
      </div>
      <form aria-label={t('partners.list.filters')} className={styles.filters} onSubmit={submit}>
        <label>
          {t('partners.list.search')}
          <input
            type="search"
            maxLength={100}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label>
          {t('partners.field.status')}
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t('partners.list.any')}</option>
            <option value="active">{t('partners.status.active')}</option>
            <option value="suspended">{t('partners.status.suspended')}</option>
          </select>
        </label>
        <button type="submit" className={styles.primary}>
          {t('partners.list.find')}
        </button>
        <a className={styles.ghost} href="#/partners">
          {t('partners.list.reset')}
        </a>
      </form>
      <ShownCount
        shown={list.data ? list.data.items.length : null}
        total={list.data ? list.data.total : null}
      />
      {list.data ? (
        list.data.items.length === 0 ? (
          <p className={styles.empty}>{t('partners.list.empty')}</p>
        ) : (
          <div aria-busy={load.loading}>
            <TableBox label={t('partners.list.caption')} cards>
              <thead>
                <tr>
                  <th scope="col">{t('partners.field.name')}</th>
                  <th scope="col">{t('partners.field.status')}</th>
                  <th scope="col">{t('partners.list.clients')}</th>
                  <th scope="col">{t('partners.list.accesses')}</th>
                  <th scope="col">{t('partners.field.scheme')}</th>
                  <th scope="col">{t('partners.list.logins')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">
                      <a href={`#/partners/${encodeURIComponent(p.id)}`}>{p.name}</a>
                    </th>
                    <td>
                      <span
                        className={styles.badge}
                        data-status={p.status === 'active' ? 'active' : 'suspended'}
                      >
                        {t(`partners.status.${p.status}`)}
                      </span>
                    </td>
                    <td>{usage(p.used.clients, p.maxClients)}</td>
                    <td>{usage(p.used.accesses, p.maxAccesses)}</td>
                    <td>
                      {formatRate(p.rateBp)} ({t(`partners.kind.${p.rateKind}`)})
                    </td>
                    <td>{p.users}</td>
                  </tr>
                ))}
              </tbody>
            </TableBox>
            {list.data.total > list.data.pageSize || list.data.page > 1 ? (
              <div className={styles.row}>
                <PageButtons
                  page={list.data.page}
                  pages={Math.max(1, Math.ceil(list.data.total / list.data.pageSize))}
                  onGo={go}
                />
              </div>
            ) : null}
          </div>
        )
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
      {creating ? (
        <PartnerFormDialog
          onClose={() => setCreating(false)}
          onDone={(id) => {
            window.location.hash = `#/partners/${encodeURIComponent(id)}`;
          }}
        />
      ) : null}
    </section>
  );
}
