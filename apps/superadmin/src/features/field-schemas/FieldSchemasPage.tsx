// СА-9: the section "Схеми й шаблони": the schemas by product and the editor. Owner and manager.
import { useEffect, useRef, useState } from 'react';
import { fieldSchemaDocSchema } from '@medtablo/shared';
import { createSchema, listSchemas } from '../../api/fieldSchemas.js';
import { listProducts } from '../../api/products.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { formatInstant } from '../clients/format.js';
import { useLoad } from '../clients/hooks.js';
import { ActionDialog, Field, LoadState, TableBox } from '../clients/parts.js';
import { SchemaEditor } from './SchemaEditor.js';

const CODE_RE = /^[a-z][a-z0-9_-]{0,31}$/;

export function FieldSchemasPage() {
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const create = useRef<HTMLButtonElement>(null);
  const fromEditor = useRef(false);
  const list = useLoad('field-schemas', async (signal) => ({
    schemas: await listSchemas(signal),
    products: await listProducts(signal),
  }));

  // Back from the editor the focused button is gone: the focus goes to "New schema".
  const shown = !editing && list.data !== undefined;
  useEffect(() => {
    if (shown && fromEditor.current) {
      fromEditor.current = false;
      create.current?.focus();
    }
  }, [shown]);

  if (editing) {
    return (
      <SchemaEditor
        id={editing}
        onBack={() => {
          fromEditor.current = true;
          setEditing(null);
          list.reload();
        }}
      />
    );
  }
  if (!list.data) return <LoadState error={list.error} retry={list.reload} />;
  const { schemas, products } = list.data;
  const productName = (code: string) => products.items.find((p) => p.code === code)?.name ?? code;

  return (
    <section className={styles.stack}>
      <p className={styles.hint}>{t('fieldSchemas.intro')}</p>
      <div className={styles.row}>
        <button
          ref={create}
          type="button"
          className={styles.primary}
          onClick={() => setCreating(true)}
        >
          {t('fieldSchemas.list.create')}
        </button>
      </div>
      {schemas.items.length === 0 ? (
        <p>{t('fieldSchemas.list.empty')}</p>
      ) : (
        <TableBox label={t('fieldSchemas.list.caption')} cards>
          <thead>
            <tr>
              <th scope="col">{t('fieldSchemas.list.name')}</th>
              <th scope="col">{t('fieldSchemas.list.product')}</th>
              <th scope="col">{t('fieldSchemas.list.code')}</th>
              <th scope="col">{t('fieldSchemas.list.version')}</th>
              <th scope="col">{t('fieldSchemas.list.fields')}</th>
              <th scope="col">{t('fieldSchemas.list.updated')}</th>
              <th scope="col">{t('fieldSchemas.list.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {schemas.items.map((s) => (
              <tr key={s.id}>
                <th scope="row">{s.name}</th>
                <td>{productName(s.productCode)}</td>
                <td>{s.code}</td>
                <td>{s.version}</td>
                <td>{s.fieldCount}</td>
                <td>{formatInstant(s.updatedAt)}</td>
                <td>
                  <button
                    type="button"
                    className={styles.button}
                    aria-label={`${t('fieldSchemas.list.edit')}: ${s.name}`}
                    onClick={() => setEditing(s.id)}
                  >
                    {t('fieldSchemas.list.edit')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </TableBox>
      )}
      {creating ? (
        <CreateDialog
          products={products.items.map((p) => ({ code: p.code, name: p.name }))}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            list.reload();
            setEditing(id);
          }}
        />
      ) : null}
    </section>
  );
}

function CreateDialog({
  products,
  onClose,
  onCreated,
}: {
  products: { code: string; name: string }[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [product, setProduct] = useState(products[0]?.code ?? '');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [bad, setBad] = useState<{ code: boolean; name: boolean }>({ code: false, name: false });
  return (
    <ActionDialog
      title={t('fieldSchemas.new.title')}
      submitLabel={t('fieldSchemas.new.submit')}
      onClose={onClose}
      onSubmit={(reason) => {
        const next = { code: !CODE_RE.test(code), name: !name.trim() };
        setBad(next);
        if (next.code || next.name || !product) return false;
        return createSchema({
          productCode: product,
          code,
          name: name.trim(),
          doc: fieldSchemaDocSchema.parse({ v: 1, fields: [] }),
          reason,
        }).then((created) => onCreated(created.id));
      }}
    >
      <Field label={t('fieldSchemas.new.product')}>
        {(a) => (
          <select {...a} value={product} onChange={(e) => setProduct(e.target.value)}>
            {products.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field
        label={t('fieldSchemas.new.code')}
        hint={t('fieldSchemas.new.codeHint')}
        error={bad.code ? t('fieldSchemas.new.badCode') : undefined}
      >
        {(a) => (
          <input {...a} maxLength={32} value={code} onChange={(e) => setCode(e.target.value)} />
        )}
      </Field>
      <Field
        label={t('fieldSchemas.new.name')}
        error={bad.name ? t('fieldSchemas.new.badName') : undefined}
      >
        {(a) => (
          <input {...a} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        )}
      </Field>
    </ActionDialog>
  );
}
