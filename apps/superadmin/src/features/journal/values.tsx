// How the journal writes action codes and the values of `before` / `after` / `details`. Unknown
// codes and keys are shown as they are: nothing is hidden from the owner.
import { t, uk, type MessageKey } from '../../i18n/uk.js';
import styles from '../clients/clients.module.css';

/** `onBehalf`: the row was written in a support session, where a bare create/update/delete is shown as such. */
export function actionName(action: string, onBehalf = false): string {
  if (onBehalf && action in uk.journal.onBehalf) {
    return t(`journal.onBehalf.${action}` as MessageKey);
  }
  const key = action.replaceAll('.', '_');
  if (key in uk.journal.actionName) return t(`journal.actionName.${key}` as MessageKey);
  if (key in uk.clients.action) return t(`clients.action.${key}` as MessageKey);
  return action;
}

function show(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return t('clients.field.notSet');
  if (key === 'endedBy' && typeof value === 'string' && value in uk.journal.endedBy) {
    return t(`journal.endedBy.${value}` as MessageKey);
  }
  if (key === 'status' && typeof value === 'string') {
    if (value in uk.products.status) return t(`products.status.${value}` as MessageKey);
    if (value in uk.clients.status) return t(`clients.status.${value}` as MessageKey);
  }
  if (typeof value === 'boolean')
    return t(value ? 'journal.valueName.yes' : 'journal.valueName.no');
  if (Array.isArray(value)) {
    return value.map((v) => show('', v)).join(', ') || t('clients.field.notSet');
  }
  if (typeof value === 'object') {
    return (
      Object.entries(value)
        .map(([k, v]) => `${k}: ${show(k, v)}`)
        .join(', ') || t('clients.field.notSet')
    );
  }
  return String(value);
}

export function Values({ values }: { values: Record<string, unknown> }) {
  const label = (key: string) => {
    if (key in uk.journal.valueName) return t(`journal.valueName.${key}` as MessageKey);
    if (key in uk.clients.valueName) return t(`clients.valueName.${key}` as MessageKey);
    return key;
  };
  return (
    <ul className={styles.plain}>
      {Object.entries(values).map(([key, value]) => (
        <li key={key} className={styles.note}>
          {label(key)}: {show(key, value)}
        </li>
      ))}
    </ul>
  );
}
