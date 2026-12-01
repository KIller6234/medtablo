import { useAuth } from '../../app/AuthProvider.js';
import { FloorsPanel } from './FloorsPanel.js';

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them. */
export default function FloorsTab() {
  const { user } = useAuth();
  if (!user) return null;
  return <FloorsPanel canEdit={user.role === 'admin' || user.role === 'editor'} />;
}
