// ДП-11: who changed what, from which value to which, and why (the platform journal of the client).
import { useEffect, useRef, useState } from 'react';
import {
  clientHistory,
  type ClientCard,
  type FormOptions,
  type History,
} from '../../api/clients.js';
import { t, uk, type MessageKey } from '../../i18n/uk.js';
import styles from './clients.module.css';
import { formatDay, formatInstant, formatMoney } from './format.js';
import { useLoad } from './hooks.js';
import { LoadState, TableBox } from './parts.js';

/** Internal ids say nothing to an operator (the login is shown next to them). */
const HIDDEN = new Set(['ownerUserId', 'endsAt', 'planId']);

type Show = (key: string, value: unknown) => string;

function formatter(card: ClientCard, options: FormOptions): Show {
  const word = (group: 'status' | 'option' | 'limit' | 'field', key: string) =>
    key in uk.clients[group] ? t(`clients.${group}.${key}` as MessageKey) : key;
  return (key, value) => {
    if (value === null || value === undefined || value === '') return t('clients.field.notSet');
    if (key === 'status') return word('status', String(value));
    if (key === 'startsOn' || key === 'endsOn') return formatDay(String(value));
    if (key === 'priceKop') return formatMoney(Number(value));
    if (key === 'region') return options.regions[Number(value)] ?? String(value);
    if (key === 'productCode') {
      return options.products.find((p) => p.code === value)?.name ?? String(value);
    }
    if (key === 'kind') {
      return value === 'no_subscription'
        ? t('clients.access.noSubscription')
        : t('clients.valueName.subscription');
    }
    if (key === 'options' && Array.isArray(value)) {
      return (
        value.map((o) => word('option', String(o))).join(', ') || t('clients.access.noOptions')
      );
    }
    if (key === 'branchIds' && Array.isArray(value)) {
      if (value.length === 0) return t('clients.access.allBranches');
      return value.map((id) => card.branches.find((b) => b.id === id)?.name ?? id).join(', ');
    }
    // Which fields were filled in; older journal rows hold the values themselves.
    if (key === 'contacts' && Array.isArray(value)) {
      return (
        value.map((field) => word('field', String(field))).join(', ') || t('clients.field.notSet')
      );
    }
    if (key === 'contacts' && typeof value === 'object') {
      const { person, phone, email } = value as Record<string, string | undefined>;
      return [person, phone, email].filter(Boolean).join(', ') || t('clients.field.notSet');
    }
    if (typeof value === 'object') {
      return (
        Object.entries(value)
          .map(([k, v]) => `${word('limit', k)} ${String(v)}`)
          .join(', ') || t('clients.field.notSet')
      );
    }
    return String(value);
  };
}

/** The database does not keep the order of keys: the dictionary's order is the reading order. */
const ORDER = Object.keys(uk.clients.valueName);

function Values({ values, show }: { values: Record<string, unknown> | null; show: Show }) {
  if (!values) return <>{t('clients.field.notSet')}</>;
  const label = (key: string) =>
    key in uk.clients.valueName ? t(`clients.valueName.${key}` as MessageKey) : key;
  return (
    <ul className={styles.plain}>
      {Object.entries(values)
        .filter(([key]) => !HIDDEN.has(key))
        .sort(([a], [b]) => ORDER.indexOf(a) - ORDER.indexOf(b))
        .map(([key, value]) => (
          <li key={key}>
            {label(key)}: {show(key, value)}
          </li>
        ))}
    </ul>
  );
}

function actionName(action: string): string {
  const key = action.replace('.', '_');
  return key in uk.clients.action ? t(`clients.action.${key}` as MessageKey) : action;
}

type Row = History['items'][number];

export function HistorySection({ card, options }: { card: ClientCard; options: FormOptions }) {
  const [page, setPage] = useState(1);
  const history = useLoad(String(page), (signal) => clientHistory(card.client.id, page, signal));
  // Older rows are added below the shown ones; nothing is replaced or cut.
  const [loaded, setLoaded] = useState<Map<number, Row[]>>(new Map());
  const status = useRef<HTMLParagraphElement>(null);
  const asked = useRef(false);
  const data = history.data;
  useEffect(() => {
    if (!data) return;
    setLoaded((m) => new Map(m).set(data.page, data.items));
    if (asked.current && data.page * data.pageSize >= data.total) {
      // The button is gone with the last rows: the focus goes to the count line.
      asked.current = false;
      queueMicrotask(() => status.current?.focus());
    }
  }, [data]);
  const show = formatter(card, options);
  const rows = [...loaded.entries()].sort(([a], [b]) => a - b).flatMap(([, items]) => items);
  const total = data?.total ?? 0;
  const more = rows.length < total;
  const loadingMore = more && page > 1 && !history.error && !loaded.has(page);

  return (
    <>
      <h3>{t('clients.history.title')}</h3>
      {rows.length === 0 && !data ? (
        <LoadState error={history.error} retry={history.reload} />
      ) : rows.length === 0 ? (
        <p className={styles.empty}>{t('clients.history.empty')}</p>
      ) : (
        <>
          <TableBox label={t('clients.history.title')} cards>
            <thead>
              <tr>
                {(['when', 'who', 'what', 'before', 'after'] as const).map((key) => (
                  <th key={key} scope="col">
                    {t(`clients.history.${key}`)}
                  </th>
                ))}
                <th scope="col">{t('clients.field.reason')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.id}>
                  <td>{formatInstant(h.at)}</td>
                  <td>{h.actor}</td>
                  <th scope="row">{actionName(h.action)}</th>
                  <td>
                    <Values values={h.before} show={show} />
                  </td>
                  <td>
                    <Values values={h.after} show={show} />
                  </td>
                  <td className={styles.note}>{h.reason}</td>
                </tr>
              ))}
            </tbody>
          </TableBox>
          <div className={styles.row}>
            <p ref={status} tabIndex={-1} role="status" className={styles.hint}>
              {t('clients.history.shown')
                .replace('{shown}', String(rows.length))
                .replace('{total}', String(total))}
            </p>
            {more ? (
              <button
                type="button"
                className={styles.button}
                aria-disabled={loadingMore}
                onClick={() => {
                  if (loadingMore) return;
                  asked.current = true;
                  const next = Math.max(...loaded.keys()) + 1;
                  if (next === page) history.reload();
                  else setPage(next);
                }}
              >
                {loadingMore ? t('clients.loading') : t('clients.history.more')}
                {loadingMore ? '' : ` (${total - rows.length})`}
              </button>
            ) : null}
          </div>
          {history.error && page > 1 ? (
            <LoadState error={history.error} retry={history.reload} />
          ) : null}
        </>
      )}
    </>
  );
}
