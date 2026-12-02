import { useAuth } from '../../app/AuthProvider.js';
import { OrganizationForm } from './OrganizationForm.js';
import { AppearancePanel } from './AppearancePanel.js';

/** The tab title (h1) is rendered by Shell; roles only lock the controls, the server enforces them. */
export default function AppearanceTab() {
  const { user } = useAuth();
  if (!user) return null;
  const canEdit = user.role === 'admin';
  return (
    <>
      <OrganizationForm canEdit={canEdit} />
      <AppearancePanel canEdit={canEdit} />
    </>
  );
}
