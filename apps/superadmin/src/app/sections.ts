import type { ComponentType } from 'react';
import type { PlatformRole } from '../api/auth.js';
import { ClientsPage } from '../features/clients/ClientsPage.js';
import { JournalPage } from '../features/journal/JournalPage.js';
import { ProductsPage } from '../features/products/ProductsPage.js';
import { ScreensPage } from '../features/screens/ScreensPage.js';
import type { MessageKey } from '../i18n/uk.js';

export interface Section {
  id: 'clients' | 'products' | 'screens' | 'journal';
  labelKey: MessageKey;
  /** The role table of ADR 0017. The server checks every request; this only hides the link. */
  roles: readonly PlatformRole[];
  component: ComponentType;
}

const ALL: readonly PlatformRole[] = ['owner', 'manager'];

const SECTIONS: readonly Section[] = [
  { id: 'clients', labelKey: 'sections.clients', roles: ALL, component: ClientsPage },
  { id: 'products', labelKey: 'sections.products', roles: ALL, component: ProductsPage },
  { id: 'screens', labelKey: 'sections.screens', roles: ALL, component: ScreensPage },
  { id: 'journal', labelKey: 'sections.journal', roles: ['owner'], component: JournalPage },
];

export const sectionsFor = (role: PlatformRole): Section[] =>
  SECTIONS.filter((s) => s.roles.includes(role));
