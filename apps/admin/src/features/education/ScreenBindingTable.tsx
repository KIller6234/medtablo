// The table "which board does each screen show" of a sector product (education: group, sport: venue). One
// component for both, so the next product only brings its texts and the name of the column it binds.
import { useEffect, useState } from 'react';
import { bindScreen } from '../../api/education.js';
import { listScreens } from '../../api/screens.js';
import { t } from '../../i18n/uk.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from './Education.module.css';
import { Card, Feedback, TableWrap, useRun } from './parts.js';

export type SectorProduct = 'education' | 'sport' | 'culture' | 'transport';
type Template = 'medical' | SectorProduct;

interface Row {
  id: string;
  name: string;
  template: Template;
  boundId: string | null;
}

export interface BindingTexts {
  title: string;
  hint: string;
  loadFailed: string;
  empty: string;
  screen: string;
  board: string;
  /** The column that picks the group or the venue. */
  target: string;
  /** "All groups" / "All venues". */
  all: string;
  medical: string;
  own: string;
  /** Shown for a screen that is bound to the other sector product. */
  other: string;
  save: string;
  /** `Save: {name}` for the accessible name of the button. */
  saveFor: (name: string) => string;
  saved: (name: string) => string;
}

export function ScreenBindingTable({
  product,
  items,
  canEdit,
  texts,
}: {
  product: SectorProduct;
  items: readonly { id: string; name: string }[];
  canEdit: boolean;
  texts: BindingTexts;
}) {
  const { busy, error, message, run } = useRun();
  const [rows, setRows] = useState<Row[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    listScreens().then(
      (r) => {
        if (!live) return;
        setLoadFailed(false);
        setRows(
          r.items.map((s) => ({
            id: s.id,
            name: s.name,
            template: s.template ?? 'medical',
            boundId:
              (product === 'education'
                ? s.eduGroupId
                : product === 'sport'
                  ? s.sportVenueId
                  : product === 'culture'
                    ? s.cultureVenueId
                    : s.transportStopId) ?? null,
          })),
        );
      },
      () => live && setLoadFailed(true),
    );
    return () => {
      live = false;
    };
  }, [product, tick]);
  const set = (id: string, patch: Partial<Row>) =>
    setRows((r) => r.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const save = (r: Row) =>
    run(
      () =>
        bindScreen(r.id, {
          template: r.template,
          ...(product === 'education'
            ? { eduGroupId: r.template === 'education' ? r.boundId : null }
            : product === 'sport'
              ? { sportVenueId: r.template === 'sport' ? r.boundId : null }
              : product === 'culture'
                ? { cultureVenueId: r.template === 'culture' ? r.boundId : null }
                : { transportStopId: r.template === 'transport' ? r.boundId : null }),
        }),
      texts.saved(r.name),
    );
  return (
    <Card title={texts.title} hint={texts.hint}>
      {loadFailed ? (
        <div role="alert" className={styles.error}>
          <p>{texts.loadFailed}</p>
          <button className={styles.ghost} type="button" onClick={() => setTick((n) => n + 1)}>
            {t('common.retry')}
          </button>
        </div>
      ) : null}
      {rows.length === 0 && !loadFailed ? (
        <EmptyState title={texts.empty} />
      ) : rows.length === 0 ? null : (
        <TableWrap label={texts.title}>
          <table className={styles.table}>
            <caption className="sr-only">{texts.title}</caption>
            <thead>
              <tr>
                <th scope="col">{texts.screen}</th>
                <th scope="col">{texts.board}</th>
                <th scope="col">{texts.target}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                // A screen of the other sector product is bound on that product's tab.
                const foreign = r.template !== 'medical' && r.template !== product;
                return (
                  <tr key={r.id}>
                    <td data-label={texts.screen}>{r.name}</td>
                    <td data-label={texts.board}>
                      <select
                        aria-label={`${texts.board}: ${r.name}`}
                        value={r.template}
                        disabled={!canEdit || foreign}
                        onChange={(e) =>
                          set(r.id, { template: e.target.value as Template, boundId: null })
                        }
                      >
                        <option value="medical">{texts.medical}</option>
                        <option value={product}>{texts.own}</option>
                        {foreign ? <option value={r.template}>{texts.other}</option> : null}
                      </select>
                    </td>
                    <td data-label={texts.target}>
                      <select
                        aria-label={`${texts.target}: ${r.name}`}
                        value={r.boundId ?? ''}
                        disabled={!canEdit || r.template !== product}
                        onChange={(e) => set(r.id, { boundId: e.target.value || null })}
                      >
                        <option value="">{texts.all}</option>
                        {items.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    {canEdit ? (
                      <td data-label={t('education.actions')}>
                        <button
                          className={styles.btn}
                          type="button"
                          aria-label={texts.saveFor(r.name)}
                          aria-disabled={busy || foreign || undefined}
                          onClick={() => {
                            if (!foreign) void save(r);
                          }}
                        >
                          {texts.save}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      <Feedback error={error} message={message} />
    </Card>
  );
}
