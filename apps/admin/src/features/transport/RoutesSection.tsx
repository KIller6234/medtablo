import { useEffect, useRef, useState, type FormEvent } from 'react';
import { TRANSPORT_KINDS } from '@medtablo/shared';
import {
  createRoute,
  deleteRoute,
  updateRoute,
  type RouteBody,
  type TransportRoute,
} from '../../api/transport.js';
import { t, tf } from '../../i18n/uk.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { EmptyState } from '../../ui/EmptyState.js';
import styles from '../education/Education.module.css';
import { Card, Feedback, Field, focusHeading, TableWrap, useRun } from '../education/parts.js';
import { Dash, kindName } from './parts.js';

const EMPTY: RouteBody = { name: '', carrier: '', kind: 'bus', destination: '' };

export function RoutesSection({
  routes,
  canEdit,
  onChanged,
}: {
  routes: TransportRoute[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const { busy, error, fieldError, message, run } = useRun();
  const [form, setForm] = useState<RouteBody>(EMPTY);
  const [editing, setEditing] = useState<(RouteBody & { id: string }) | null>(null);
  const editForm = useRef<HTMLFormElement>(null);
  const [removing, setRemoving] = useState<TransportRoute | null>(null);

  const editingId = editing?.id;
  useEffect(() => {
    if (!editingId) return;
    editForm.current?.querySelector<HTMLElement>('input')?.focus();
    editForm.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editingId]);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => createRoute(form))) {
      setForm(EMPTY);
      onChanged();
    }
  };
  const back = (id: string) =>
    setTimeout(() => document.getElementById(`transport-route-edit-${id}`)?.focus(), 0);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const { id, ...rest } = editing;
    if (await run(() => updateRoute(id, rest))) {
      setEditing(null);
      onChanged();
      back(id);
    }
  };
  const fields = (v: RouteBody, set: (v: RouteBody) => void) => (
    <>
      <Field label={t('transport.routes.name')} name="name" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={v.name}
            maxLength={60}
            required
            onChange={(e) => set({ ...v, name: e.target.value })}
          />
        )}
      </Field>
      <Field label={t('transport.routes.kind')} name="kind" error={fieldError}>
        {(id, a) => (
          <select
            id={id}
            {...a}
            value={v.kind}
            onChange={(e) => set({ ...v, kind: e.target.value as RouteBody['kind'] })}
          >
            {TRANSPORT_KINDS.map((k) => (
              <option key={k} value={k}>
                {kindName(k)}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={t('transport.routes.carrier')} name="carrier" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={v.carrier}
            maxLength={60}
            onChange={(e) => set({ ...v, carrier: e.target.value })}
          />
        )}
      </Field>
      <Field label={t('transport.routes.destination')} name="destination" error={fieldError}>
        {(id, a) => (
          <input
            id={id}
            {...a}
            value={v.destination}
            maxLength={80}
            onChange={(e) => set({ ...v, destination: e.target.value })}
          />
        )}
      </Field>
    </>
  );
  return (
    <Card title={t('transport.routes.title')} hint={t('transport.routes.hint')}>
      {canEdit && !editing ? (
        <form className={styles.form} onSubmit={add}>
          {fields(form, setForm)}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('transport.routes.add')}
          </button>
        </form>
      ) : null}
      {editing ? (
        <form
          ref={editForm}
          className={styles.form}
          onSubmit={save}
          aria-label={tf('transport.routes.editTitle', { name: editing.name })}
        >
          {fields(editing, (v) => setEditing({ id: editing.id, ...v }))}
          <button className={styles.btn} type="submit" aria-disabled={busy || undefined}>
            {t('transport.routes.save')}
          </button>
          <button
            className={styles.ghost}
            type="button"
            onClick={() => {
              const id = editing.id;
              setEditing(null);
              back(id);
            }}
          >
            {t('common.cancel')}
          </button>
        </form>
      ) : null}
      <Feedback error={error} message={message} />
      {routes.length === 0 ? (
        <EmptyState title={t('transport.routes.empty')} text={t('transport.routes.emptyText')} />
      ) : (
        <TableWrap label={t('transport.routes.title')}>
          <table className={styles.table}>
            <caption className="sr-only">{t('transport.routes.title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('transport.routes.name')}</th>
                <th scope="col">{t('transport.routes.kind')}</th>
                <th scope="col">{t('transport.routes.carrier')}</th>
                <th scope="col">{t('transport.routes.destination')}</th>
                {canEdit ? (
                  <th scope="col">
                    <span className="sr-only">{t('education.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {routes.map((r) => (
                <tr key={r.id}>
                  <td data-label={t('transport.routes.name')}>{r.name}</td>
                  <td data-label={t('transport.routes.kind')}>{kindName(r.kind)}</td>
                  <td data-label={t('transport.routes.carrier')}>{r.carrier || <Dash />}</td>
                  <td data-label={t('transport.routes.destination')}>
                    {r.destination || <Dash />}
                  </td>
                  {canEdit ? (
                    <td data-label={t('education.actions')}>
                      <div className={styles.row}>
                        <button
                          id={`transport-route-edit-${r.id}`}
                          className={styles.ghost}
                          type="button"
                          aria-label={tf('transport.routes.editLabel', { name: r.name })}
                          onClick={() =>
                            setEditing({
                              id: r.id,
                              name: r.name,
                              carrier: r.carrier,
                              kind: r.kind,
                              destination: r.destination,
                            })
                          }
                        >
                          {t('transport.routes.edit')}
                        </button>
                        <button
                          className={styles.danger}
                          type="button"
                          aria-label={tf('transport.routes.removeLabel', { name: r.name })}
                          onClick={() => setRemoving(r)}
                        >
                          {t('transport.routes.remove')}
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {removing ? (
        <ConfirmDialog
          title={tf('transport.routes.confirmTitle', { name: removing.name })}
          text={tf('transport.routes.confirmText', { count: removing.departures })}
          confirmLabel={t('transport.routes.remove')}
          busy={busy}
          error={error}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            if (
              await run(() => deleteRoute(removing.id, removing.departures), t('education.deleted'))
            ) {
              setRemoving(null);
              onChanged();
              focusHeading();
            }
          }}
        />
      ) : null}
    </Card>
  );
}
