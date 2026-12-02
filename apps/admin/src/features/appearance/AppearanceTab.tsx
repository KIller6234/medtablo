import { useAuth } from '../../app/AuthProvider.js';
import { AppearancePanel } from './AppearancePanel.js';

/** The tab title (h1) is rendered by Shell; roles only lock the controls, the server enforces them. */
export default function AppearanceTab() {
  const { user } = useAuth();
  if (!user) return null;
  return <AppearancePanel canEdit={user.role === 'admin'} />;
}
