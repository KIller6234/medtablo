import type { ComponentType } from 'react';
import type { PlatformRole } from '../api/auth.js';
import { ApkPage } from '../features/apk/ApkPage.js';
import { FieldSchemasPage } from '../features/field-schemas/FieldSchemasPage.js';
import { DashboardPage } from '../features/dashboard/DashboardPage.js';
import { ClientsPage } from '../features/clients/ClientsPage.js';
import { JournalPage } from '../features/journal/JournalPage.js';
import { KbPage } from '../features/support/KbPage.js';
import { MyClientsPage } from '../features/partner-cabinet/MyClientsPage.js';
import { MySalesPage } from '../features/partner-cabinet/MySalesPage.js';
import { PartnersPage } from '../features/partners/PartnersPage.js';
import { MonitoringPage } from '../features/monitoring/MonitoringPage.js';
import { ProductsPage } from '../features/products/ProductsPage.js';
import { ScreensPage } from '../features/screens/ScreensPage.js';
import { SettingsPage } from '../features/settings/SettingsPage.js';
import { SupportPage } from '../features/support/SupportPage.js';
import { TeamPage } from '../features/team/TeamPage.js';
import type { MessageKey } from '../i18n/uk.js';

export interface Section {
  id:
    | 'dashboard'
    | 'clients'
    | 'products'
    | 'schemas'
    | 'screens'
    | 'support'
    | 'kb'
    | 'apk'
    | 'monitoring'
    | 'settings'
    | 'team'
    | 'journal'
    | 'partners'
    | 'my-clients'
    | 'my-sales';
  labelKey: MessageKey;
  /** The role table of ADR 0017. The server checks every request; this only hides the link. */
  roles: readonly PlatformRole[];
  component: ComponentType;
}

const ALL: readonly PlatformRole[] = ['owner', 'manager'];
const PARTNER: readonly PlatformRole[] = ['partner'];

const SECTIONS: readonly Section[] = [
  { id: 'dashboard', labelKey: 'sections.dashboard', roles: ALL, component: DashboardPage },
  { id: 'clients', labelKey: 'sections.clients', roles: ALL, component: ClientsPage },
  { id: 'partners', labelKey: 'sections.partners', roles: ALL, component: PartnersPage },
  { id: 'products', labelKey: 'sections.products', roles: ALL, component: ProductsPage },
  { id: 'schemas', labelKey: 'sections.schemas', roles: ALL, component: FieldSchemasPage },
  { id: 'screens', labelKey: 'sections.screens', roles: ALL, component: ScreensPage },
  { id: 'support', labelKey: 'sections.support', roles: ALL, component: SupportPage },
  { id: 'kb', labelKey: 'sections.kb', roles: ALL, component: KbPage },
  { id: 'apk', labelKey: 'sections.apk', roles: ALL, component: ApkPage },
  { id: 'monitoring', labelKey: 'sections.monitoring', roles: ALL, component: MonitoringPage },
  { id: 'settings', labelKey: 'sections.settings', roles: ALL, component: SettingsPage },
  { id: 'team', labelKey: 'sections.team', roles: ['owner'], component: TeamPage },
  { id: 'journal', labelKey: 'sections.journal', roles: ['owner'], component: JournalPage },
  // The partner sees only these two (ADR 0050); the server refuses every other route to it.
  { id: 'my-clients', labelKey: 'sections.myClients', roles: PARTNER, component: MyClientsPage },
  { id: 'my-sales', labelKey: 'sections.mySales', roles: PARTNER, component: MySalesPage },
];

export const sectionsFor = (role: PlatformRole): Section[] =>
  SECTIONS.filter((s) => s.roles.includes(role));
