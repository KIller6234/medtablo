import { useAuth } from '../../app/AuthProvider.js';
import { InvitationsPanel } from './InvitationsPanel.js';
import { UsersPanel } from './UsersPanel.js';

/** The tab title (h1) is rendered by Shell; the tab exists for administrators only. */
export default function UsersTab() {
  const { user } = useAuth();
  if (!user) return null;
  // The own role is read once at start: a reload makes the header follow the new one.
  return (
    <>
      <UsersPanel selfId={user.id} onTransferred={() => window.location.reload()} />
      <InvitationsPanel />
    </>
  );
}
