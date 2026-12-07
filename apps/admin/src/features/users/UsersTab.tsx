import { useAuth } from '../../app/AuthProvider.js';
import { UsersPanel } from './UsersPanel.js';

/** The tab title (h1) is rendered by Shell; the tab exists for the admin only. */
export default function UsersTab() {
  const { user } = useAuth();
  if (!user) return null;
  return <UsersPanel selfId={user.id} />;
}
