import { isAdminRole } from '@medtablo/shared';
import { useState } from 'react';
import { useAuth } from '../../app/AuthProvider.js';
import { QueueCheckPanel } from './QueueCheckPanel.js';
import { QueueSettingsForm } from './QueueSettingsForm.js';
import { QueueStatusPanel } from './QueueStatusPanel.js';

/** The tab title (h1) is rendered by Shell; roles only lock the controls, the server enforces them. */
export default function QueueTab() {
  const { user } = useAuth();
  const [refreshKey, setRefreshKey] = useState(0);
  const [dirty, setDirty] = useState(false);
  if (!user) return null;
  const canEdit = isAdminRole(user.role);
  return (
    <>
      <QueueSettingsForm
        canEdit={canEdit}
        onSaved={() => setRefreshKey((k) => k + 1)}
        onDirtyChange={setDirty}
      />
      <QueueStatusPanel refreshKey={refreshKey} />
      <QueueCheckPanel canEdit={canEdit} unsaved={dirty} />
    </>
  );
}
