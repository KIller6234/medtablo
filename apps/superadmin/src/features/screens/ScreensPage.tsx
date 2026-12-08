// СА-5, read only: the screens of every client. The APK version and the device type are not stored
// yet, so their columns show a dash.
import { useState, type FormEvent } from 'react';
import { listScreens, screenClients, type ScreenList } from '../../api/screens.js';
import { t } from '../../i18n/uk.js';
import { goTo, useFilters } from '../../ui/filters.js';
import { Pager } from '../../ui/Pager.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { LoadState, TableBox } from '../clients/parts.js';

const FILTERS = ['search', 'client', 'status'] as const;
type Values = Record<(typeof FILTERS)[number], string>;
type Clients = Awaited<ReturnType<typeof screenClients>>['items'];

export function ScreensPage() {
  const { query, params } = useFilters(FILTERS);
  const clients = useLoad('clients', screenClients);
  const list = useLoad(params.toString(), (signal) => listScreens(params, signal));

  return (
    <section className={styles.stack}>
      {clients.data ? (
        <FilterForm key={query} initial={params} clients={clients.data.items} />
      ) : (
        <LoadState error={clients.error} retry={clients.reload} />
      )}
      {list.data ? (
        <>
          <Pager section="screens" params={params} list={list.data} />
          <Results items={list.data.items} />
        </>
      ) : (
        <LoadState error={list.error} retry={list.reload} />
      )}
    </section>
  );
}

function FilterForm({ initial, clients }: { initial: URLSearchParams; clients: Clients }) {
  const [values, setValues] = useState<Values>(
    () => Object.fromEntries(FILTERS.map((k) => [k, initial.get(k) ?? ''])) as Values,
  );
  const set = (key: keyof Values) => (e: { target: { value: string } }) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));

  function submit(e: FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams();
    for (const key of FILTERS) if (values[key].trim()) params.set(key, values[key].trim());
    goTo('screens', params);
  }

  return (
    <form role="search" className={styles.filters} onSubmit={submit}>
      <label>
        {t('screenList.search')}
        <input type="search" maxLength={100} value={values.search} onChange={set('search')} />
      </label>
      <label>
        {t('screenList.client')}
        <select value={values.client} onChange={set('client')}>
          <option value="">{t('clients.list.any')}</option>
          {clients.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('screenList.connection')}
        <select value={values.status} onChange={set('status')}>
          <option value="">{t('clients.list.any')}</option>
          <option value="online">{t('screenList.online')}</option>
          <option value="offline">{t('screenList.offline')}</option>
        </select>
      </label>
      <button type="submit" className={styles.primary}>
        {t('clients.list.find')}
      </button>
      <a className={styles.button} href="#/screens">
        {t('clients.list.reset')}
      </a>
    </form>
  );
}

const COLUMNS = [
  'name',
  'client',
  'branch',
  'floor',
  'status',
  'apk',
  'device',
  'lastSeen',
] as const;
const STATUS_CLASS = { online: styles.badge, offline: styles.error, never: styles.muted };

function Results({ items }: { items: ScreenList['items'] }) {
  if (items.length === 0) return <p className={styles.empty}>{t('screenList.empty')}</p>;
  const dash = t('clients.field.notSet');
  const zone = (floor: ScreenList['items'][number]['floor']) => {
    if (!floor) return t('screenList.allFloors');
    return floor.name ? `${floor.number}: ${floor.name}` : String(floor.number);
  };
  return (
    <TableBox label={t('screenList.title')}>
      <thead>
        <tr>
          {COLUMNS.map((key) => (
            <th key={key} scope="col">
              {t(`screenList.column.${key}`)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {items.map((s) => (
          <tr key={s.id}>
            <th scope="row">{s.name}</th>
            <td>
              <a href={`#/clients/${encodeURIComponent(s.client.id)}`}>{s.client.name}</a>
            </td>
            <td>{s.branch ?? dash}</td>
            <td>{zone(s.floor)}</td>
            <td>
              <span className={STATUS_CLASS[s.status]}>{t(`screenList.${s.status}`)}</span>
            </td>
            <td>{dash}</td>
            <td>{dash}</td>
            <td>{s.lastSeenAt ? formatInstant(s.lastSeenAt) : dash}</td>
          </tr>
        ))}
      </tbody>
    </TableBox>
  );
}
