// «Мої клієнти» of a partner (ДП-10, ADR 0050). Addresses: #/my-clients[?search], #/my-clients/<id>[?created=1].
// The partner sees only its own clients; the server filters every call by the session.
import { useRef, useState, type FormEvent } from 'react';
import { myClients, myOptions, overview } from '../../api/partners.js';
import { useHash } from '../../app/router.js';
import { t } from '../../i18n/uk.js';
import { PageButtons } from '../../ui/Pager.js';
import styles from '../clients/clients.module.css';
import { formatDay } from '../clients/format.js';
import { useHeadingFocus, useLoad, usePageTitle } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';
import { ShownCount } from '../partners/parts.js';
import { MyClientCardPage } from './MyClientCard.js';
import { NewClientDialog } from './MyDialogs.js';

const PREFIX = '#/my-clients';

/** The first segment of the address; a malformed one (`%`) counts as none, not a crash. */
function firstSegment(path: string): string {
  try {
    return decodeURIComponent(path.split('/').filter(Boolean)[0] ?? '');
  } catch {
    return '';
  }
}

export function MyClientsPage() {
  const hash = useHash();
  const rest = hash.startsWith(PREFIX) ? hash.slice(PREFIX.length) : '';
  const [path = '', query = ''] = rest.split('?');
  const id = firstSegment(path);
  const first = useRef(path);
  const moved = useRef(false);
  if (path !== first.current) moved.current = true;
  return id ? (
    <MyClientCardPage
      key={id}
      id={id}
      focus={moved.current}
      created={new URLSearchParams(query).get('created') === '1'}
    />
  ) : (
    <MyClientList key="list" query={query} focus={moved.current} />
  );
}

function MyClientList({ query, focus }: { query: string; focus: boolean }) {
  const given = new URLSearchParams(query);
  const params = new URLSearchParams();
  for (const key of ['search', 'page']) if (given.get(key)) params.set(key, given.get(key)!);
  const load = useLoad(`mine:${params.toString()}`, (s) => myClients(params, s));
  const list = { ...load, data: load.data ?? load.previous };
  const used = useLoad('overview', overview);
  const products = useLoad('my-options', myOptions);
  const heading = useHeadingFocus(focus);
  usePageTitle(t('sections.myClients'));
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState(given.get('search') ?? '');
  const productName = (code: string) =>
    products.data?.products.find((p) => p.code === code)?.name ?? code;

  function submit(e: FormEvent) {
    e.preventDefault();
    window.location.hash = search.trim()
      ? `#/my-clients?search=${encodeURIComponent(search.trim())}`
      : '#/my-clients';
  }
  const go = (page: number) => {
    const next = new URLSearchParams(params);
    next.set('page', String(page));
    window.location.hash = `#/my-clients?${next.toString()}`;
  };
  const room = used.data
    ? used.data.partner.used.clients < used.data.partner.quota.maxClients
    : true;

  return (
    <section className={styles.stack}>
      <div className={`${styles.head} ${styles.headEnd}`}>
        <h2 ref={heading} tabIndex={-1} className={styles.visuallyHidden}>
          {t('partners.my.title')}
        </h2>
        <p>
          {used.data
            ? t('partners.my.quota')
                .replace('{used}', String(used.data.partner.used.clients))
                .replace('{max}', String(used.data.partner.quota.maxClients))
            : ''}
        </p>
        <button type="button" className={styles.primary} onClick={() => setCreating(true)}>
          {t('partners.my.add')}
        </button>
      </div>
      <p role="status" className={room ? undefined : styles.warning}>
        {room ? '' : t('partners.my.full')}
      </p>
      <form aria-label={t('partners.my.filters')} className={styles.filters} onSubmit={submit}>
        <label>
          {t('partners.list.search')}
          <input
            type="search"
            maxLength={100}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <button type="submit" className={styles.primary}>
          {t('partners.list.find')}
        </button>
        <a className={styles.ghost} href="#/my-clients">
          {t('partners.list.reset')}
        </a>
      </form>
      <ShownCount
        shown={list.data ? list.data.items.length : null}
        total={list.data ? list.data.total : null}
      />
      {list.data ? (
        list.data.items.length === 0 ? (
          <p className={styles.empty}>{t('partners.my.empty')}</p>
        ) : (
          <div aria-busy={load.loading}>
            <TableBox label={t('partners.my.caption')} cards>
              <thead>
                <tr>
                  <th scope="col">{t('partners.accrual.client')}</th>
                  <th scope="col">{t('partners.my.edrpou')}</th>
                  <th scope="col">{t('partners.my.accesses')}</th>
                  <th scope="col">{t('partners.card.created')}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">
                      <a href={`#/my-clients/${encodeURIComponent(c.id)}`}>{c.name}</a>
                    </th>
                    <td>{c.edrpou ?? '—'}</td>
                    <td>
                      {c.accesses.length === 0 ? (
                        t('partners.my.noAccess')
                      ) : (
                        <ul className={styles.plain}>
                          {c.accesses.map((a) => (
                            <li key={a.productCode}>
                              {productName(a.productCode)}:{' '}
                              {t(`clients.status.${a.status as 'trial'}`)}
                              {a.endsOn ? ` ${t('partners.my.until')} ${formatDay(a.endsOn)}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td>{formatDay(c.createdAt.slice(0, 10))}</td>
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
        <NewClientDialog
          onClose={() => setCreating(false)}
          onDone={(id) => {
            window.location.hash = `#/my-clients/${encodeURIComponent(id)}?created=1`;
          }}
        />
      ) : null}
    </section>
  );
}
