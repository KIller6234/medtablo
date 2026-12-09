import { useAuth } from '../../app/AuthProvider.js';
import { ScreensPanel } from './ScreensPanel.js';

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them. */
export default function ScreensTab() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <ScreensPanel
      canEdit={user.role !== 'viewer'}
      canUnpair={user.role === 'admin' || user.role === 'owner'}
    />
  );
}
