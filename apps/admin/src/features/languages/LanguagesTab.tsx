import { useAuth } from '../../app/AuthProvider.js';
import { LangRotationPanel } from './LangRotationPanel.js';

/**
 * The tab title (h1) is rendered by Shell. Only the board rotation lives here so far; task 4.3
 * adds the language table, the translation editors and the import/export above or beside it.
 */
export default function LanguagesTab() {
  const { user } = useAuth();
  if (!user) return null;
  return <LangRotationPanel canEdit={user.role === 'admin'} />;
}
