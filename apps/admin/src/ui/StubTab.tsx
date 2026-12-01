import { t } from '../i18n/uk.js';
import { EmptyState } from './EmptyState.js';

/** Placeholder body of a tab that has no function yet. The tab title (h1) is rendered by Shell. */
export function StubTab() {
  return <EmptyState title={t('common.stubTitle')} text={t('common.stubText')} />;
}
