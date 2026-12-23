// The history of the versions of a schema (СА-9): read only; a version can be taken as the base of the
// editor, and is saved only through the usual save with a reason.
import { useRef, useState } from 'react';
import type { FieldSchemaDoc } from '@medtablo/shared';
import { getRevision, type SchemaDetail, type SchemaRevision } from '../../api/fieldSchemas.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { errorText } from '../clients/hooks.js';
import { formatInstant } from '../clients/format.js';
import { TableBox } from '../clients/parts.js';
import local from './fieldSchemas.module.css';

export function History({
  detail,
  onUseAsBase,
}: {
  detail: SchemaDetail;
  onUseAsBase: (doc: FieldSchemaDoc) => void;
}) {
  const [open, setOpen] = useState<SchemaRevision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const back = () => {
    setOpen(null);
    const el = opener.current;
    requestAnimationFrame(() => el?.focus());
  };

  const view = async (version: number, from: HTMLElement) => {
    opener.current = from;
    setError(null);
    try {
      setOpen(await getRevision(detail.id, version));
      requestAnimationFrame(() => title.current?.focus());
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <section className={styles.panel} aria-labelledby="history-h">
      <h3 id="history-h">{t('fieldSchemas.history.title')}</h3>
      <p className={styles.hint}>{t('fieldSchemas.history.kept')}</p>
      {detail.revisions.length === 0 ? (
        <p>{t('fieldSchemas.history.empty')}</p>
      ) : (
        <div className={local.history}>
          <TableBox label={t('fieldSchemas.history.title')} cards>
            <thead>
              <tr>
                <th scope="col">{t('fieldSchemas.history.version')}</th>
                <th scope="col">{t('fieldSchemas.history.when')}</th>
                <th scope="col">{t('fieldSchemas.history.author')}</th>
                <th scope="col">{t('fieldSchemas.history.reason')}</th>
                <th scope="col">{t('fieldSchemas.list.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {detail.revisions.map((r) => (
                <tr key={r.version}>
                  <th scope="row">{r.version}</th>
                  <td>{formatInstant(r.createdAt)}</td>
                  <td>{r.updatedBy}</td>
                  <td className={styles.note}>{r.reason}</td>
                  <td>
                    <button
                      type="button"
                      className={styles.button}
                      aria-label={`${t('fieldSchemas.history.view')} ${r.version}`}
                      onClick={(e) => void view(r.version, e.currentTarget)}
                    >
                      {t('fieldSchemas.history.view')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableBox>
        </div>
      )}
      {error ? (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      ) : null}
      {open ? (
        <div
          className={styles.stack}
          role="region"
          aria-label={`${t('fieldSchemas.history.viewing')} ${open.version}`}
        >
          <h4
            ref={title}
            tabIndex={-1}
          >{`${t('fieldSchemas.history.viewing')} ${open.version}`}</h4>
          <ul>
            {open.doc.fields.map((f) => (
              <li key={f.key}>
                {`${f.key} (${t(`fieldSchemas.types.${f.type}`)}): ${f.label.uk}`}
              </li>
            ))}
          </ul>
          <div className={styles.row}>
            <button
              type="button"
              className={styles.button}
              onClick={() => {
                onUseAsBase(open.doc);
                back();
              }}
            >
              {t('fieldSchemas.history.useAsBase')}
            </button>
            <button type="button" className={styles.button} onClick={back}>
              {t('fieldSchemas.history.close')}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
