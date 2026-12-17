// ДП-1: the product catalogue. Only the owner gets the edit buttons (the server decides).
import { useState } from 'react';
import {
  listProducts,
  PRODUCT_STATUSES,
  updateProduct,
  type Product,
  type ProductStatus,
} from '../../api/products.js';
import { t } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';
import { useLoad } from '../clients/hooks.js';
import { ActionDialog, Field, LoadState, TableBox } from '../clients/parts.js';

export function ProductsPage() {
  const list = useLoad('products', listProducts);
  const [editing, setEditing] = useState<Product | null>(null);

  if (!list.data) return <LoadState error={list.error} retry={list.reload} />;
  const { canEdit, items } = list.data;

  return (
    <section className={styles.stack}>
      <p className={styles.hint}>{t('products.retiredHint')}</p>
      <TableBox label={t('products.title')} cards>
        <thead>
          <tr>
            <th scope="col">{t('products.name')}</th>
            <th scope="col">{t('products.code')}</th>
            <th scope="col">{t('products.description')}</th>
            <th scope="col">{t('products.statusLabel')}</th>
            {canEdit ? <th scope="col">{t('products.actions')}</th> : null}
          </tr>
        </thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.code}>
              <th scope="row">{p.name}</th>
              <td>{p.code}</td>
              <td className={styles.note}>{p.description || t('clients.field.notSet')}</td>
              <td>{t(`products.status.${p.status}`)}</td>
              {canEdit ? (
                <td>
                  <button
                    type="button"
                    className={styles.button}
                    aria-label={`${t('products.edit')}: ${p.name}`}
                    onClick={() => setEditing(p)}
                  >
                    {t('products.edit')}
                  </button>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </TableBox>
      {editing ? (
        <EditDialog product={editing} onDone={list.reload} onClose={() => setEditing(null)} />
      ) : null}
    </section>
  );
}

function EditDialog({
  product,
  onDone,
  onClose,
}: {
  product: Product;
  onDone: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(product.name);
  const [description, setDescription] = useState(product.description);
  const [status, setStatus] = useState<ProductStatus>(product.status);
  const [noName, setNoName] = useState(false);

  return (
    <ActionDialog
      title={`${t('products.editTitle')}: ${product.code}`}
      onClose={onClose}
      onSubmit={(reason) => {
        setNoName(!name.trim());
        if (!name.trim()) return false;
        const body = { name: name.trim(), description: description.trim(), status, reason };
        return updateProduct(product.code, body).then(onDone);
      }}
    >
      <Field label={t('products.name')} error={noName ? t('products.nameRequired') : undefined}>
        {(a) => (
          <input {...a} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        )}
      </Field>
      <Field label={t('products.description')}>
        {(a) => (
          <textarea
            {...a}
            rows={4}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        )}
      </Field>
      <Field label={t('products.statusLabel')}>
        {(a) => (
          <select
            {...a}
            value={status}
            onChange={(e) => setStatus(e.target.value as ProductStatus)}
          >
            {PRODUCT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`products.status.${s}`)}
              </option>
            ))}
          </select>
        )}
      </Field>
    </ActionDialog>
  );
}
