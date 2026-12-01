import { useAuth } from '../../app/AuthProvider.js';
import { SchedulePanel } from './SchedulePanel.js';

/** The tab title (h1) is rendered by Shell; roles only hide controls, the server enforces them. */
export default function ScheduleTab() {
  const { user } = useAuth();
  if (!user) return null;
  return <SchedulePanel canEdit={user.role === 'admin' || user.role === 'editor'} />;
}
