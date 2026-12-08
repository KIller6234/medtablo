import { isAdminRole } from '@medtablo/shared';
import { useAuth } from '../../app/AuthProvider.js';
import { subRoute, useHash } from '../../app/router.js';
import { LanguageEditor } from './LanguageEditor.js';
import { LanguagesPanel } from './LanguagesPanel.js';

/**
 * The tab title (h1) is rendered by Shell. `#/languages` is the one list of languages (shown on the
 * board in order, then the others) with the interval; `#/languages/<code>` is the translation
 * editor of one language (ADR 0011).
 */
export default function LanguagesTab() {
  const { user } = useAuth();
  const code = subRoute(useHash());
  if (!user) return null;
  if (code) return <LanguageEditor key={code} code={code} role={user.role} />;
  return <LanguagesPanel canManage={isAdminRole(user.role)} />;
}
