// СА-5: the screens of every client. The device type comes from the last heartbeat the server saw;
// the APK version is not reported by the player yet (P3.8), so its column shows a dash. The owner
// can unpair a screen (with a reason); "reload the player" waits for a command channel (P3.8).
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { listScreens, screenClients, unpairScreen, type ScreenList } from '../../api/screens.js';
import { t } from '../../i18n/uk.js';
import { goTo, useFilters } from '../../ui/filters.js';
import { Pager } from '../../ui/Pager.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { ActionDialog, LoadState, TableBox } from '../clients/parts.js';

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
          <Results
            items={list.data.items}
            canUnpair={list.data.canUnpair}
            onChanged={list.reload}
          />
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
      <a className={styles.ghost} href="#/screens">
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

type Item = ScreenList['items'][number];

function Results({
  items,
  canUnpair,
  onChanged,
}: {
  items: Item[];
  canUnpair: boolean;
  onChanged: () => void;
}) {
  const [target, setTarget] = useState<Item | null>(null);
  const [notice, setNotice] = useState('');
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const bodyId = useId();
  // The button of the unpaired row is gone after the reload: the focus goes to the result line.
  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice, items]);
  if (items.length === 0) return <p className={styles.empty}>{t('screenList.empty')}</p>;
  const dash = t('clients.field.notSet');
  const zone = (floor: ScreenList['items'][number]['floor']) => {
    if (!floor) return t('screenList.allFloors');
    return floor.name ? `${floor.number}: ${floor.name}` : String(floor.number);
  };
  return (
    <>
      {notice ? (
        <p ref={noticeRef} tabIndex={-1} role="status" className={styles.hint}>
          {notice}
        </p>
      ) : null}
      {target ? (
        <ActionDialog
          title={t('screenList.unpair.title')}
          submitLabel={t('screenList.unpair.action')}
          reasonLabel={t('screenList.unpair.reason')}
          describedBy={bodyId}
          onClose={() => setTarget(null)}
          onSubmit={(reason) =>
            unpairScreen(target.id, reason).then(({ changed }) => {
              setNotice(
                t(changed ? 'screenList.unpair.done' : 'screenList.unpair.already').replace(
                  '{screen}',
                  () => target.name,
                ),
              );
              onChanged();
            })
          }
        >
          <p id={bodyId}>
            {t('screenList.unpair.body')
              .replace('{screen}', () => target.name)
              .replace('{client}', () => target.client.name)}
          </p>
        </ActionDialog>
      ) : null}
      <TableBox label={t('screenList.title')} cards>
        <thead>
          <tr>
            {COLUMNS.map((key) => (
              <th key={key} scope="col">
                {t(`screenList.column.${key}`)}
              </th>
            ))}
            {canUnpair ? <th scope="col">{t('screenList.column.actions')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {items.map((s) => (
            <tr key={s.id}>
              <th scope="row">{s.name}</th>
              <td className={styles.wide}>
                <a
                  className={styles.clamp}
                  href={`#/clients/${encodeURIComponent(s.client.id)}`}
                  title={s.client.name}
                >
                  {s.client.name}
                </a>
              </td>
              <td>{s.branch ?? dash}</td>
              <td>{zone(s.floor)}</td>
              <td>
                <span className={styles.badge} data-status={s.status}>
                  {t(`screenList.${s.status}`)}
                </span>
              </td>
              <td>{dash}</td>
              <td>{s.device ? t(`screenList.device.${s.device}`) : dash}</td>
              <td>{s.lastSeenAt ? formatInstant(s.lastSeenAt) : dash}</td>
              {canUnpair ? (
                <td>
                  {s.status === 'unpaired' ? null : (
                    <button
                      type="button"
                      className={styles.button}
                      aria-label={t('screenList.unpair.actionLabel').replace(
                        '{screen}',
                        () => s.name,
                      )}
                      onClick={() => {
                        setNotice('');
                        setTarget(s);
                      }}
                    >
                      {t('screenList.unpair.action')}
                    </button>
                  )}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </TableBox>
    </>
  );
}
