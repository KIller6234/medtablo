import { isAdminRole } from '@medtablo/shared';
import { useState } from 'react';
import { useAuth } from '../../app/AuthProvider.js';
import { AlertSettingsForm } from './AlertSettingsForm.js';
import { AlertStatusPanel } from './AlertStatusPanel.js';
import { AlertTestPanel } from './AlertTestPanel.js';

/** The tab title (h1) is rendered by Shell; roles only lock the controls, the server enforces them. */
export default function AlertsTab() {
  const { user } = useAuth();
  const [refreshKey, setRefreshKey] = useState(0);
  if (!user) return null;
  return (
    <>
      <AlertSettingsForm
        canEdit={isAdminRole(user.role)}
        onSaved={() => setRefreshKey((k) => k + 1)}
      />
      <AlertStatusPanel refreshKey={refreshKey} />
      <AlertTestPanel canEdit={user.role !== 'viewer'} />
    </>
  );
}
