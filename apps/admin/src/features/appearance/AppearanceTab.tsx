import { isAdminRole } from '@medtablo/shared';
import { useAuth } from '../../app/AuthProvider.js';
import { OrganizationForm } from './OrganizationForm.js';
import { AppearancePanel } from './AppearancePanel.js';
import { BrandingPanel } from './BrandingPanel.js';
import { TickerPanel } from '../ticker/TickerPanel.js';
import { EmbedSettings } from './EmbedSettings.js';
import { LogoPanel } from './LogoPanel.js';
import { BoardBrandPanel } from './BoardBrandPanel.js';
import { BoardViewPanel } from './BoardViewPanel.js';
import { NightReloadPanel } from './NightReloadPanel.js';

/** The tab title (h1) is rendered by Shell; roles only lock the controls, the server enforces them. */
export default function AppearanceTab() {
  const { user } = useAuth();
  if (!user) return null;
  const canEdit = isAdminRole(user.role);
  // The logo is part of the branding: only the owner changes it (ADR 0019).
  const isOwner = user.role === 'owner';
  return (
    <>
      <OrganizationForm canEdit={canEdit} />
      <LogoPanel canEdit={isOwner} />
      <BrandingPanel canEdit={isOwner} />
      <BoardBrandPanel canEdit={isOwner} />
      <AppearancePanel canEdit={canEdit} />
      <BoardViewPanel canEdit={canEdit} />
      <NightReloadPanel canEdit={canEdit} />
      <TickerPanel canEdit={user.role !== 'viewer'} />
      <EmbedSettings canEdit={canEdit} />
    </>
  );
}
