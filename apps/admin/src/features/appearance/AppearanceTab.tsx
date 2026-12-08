import { isAdminRole } from '@medtablo/shared';
import { useAuth } from '../../app/AuthProvider.js';
import { OrganizationForm } from './OrganizationForm.js';
import { AppearancePanel } from './AppearancePanel.js';
import { LogoPanel } from './LogoPanel.js';

/** The tab title (h1) is rendered by Shell; roles only lock the controls, the server enforces them. */
export default function AppearanceTab() {
  const { user } = useAuth();
  if (!user) return null;
  const canEdit = isAdminRole(user.role);
  return (
    <>
      <OrganizationForm canEdit={canEdit} />
      <LogoPanel canEdit={canEdit} />
      <AppearancePanel canEdit={canEdit} />
    </>
  );
}
