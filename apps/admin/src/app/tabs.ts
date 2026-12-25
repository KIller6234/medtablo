import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { Role } from '@medtablo/shared';
import type { MessageKey } from '../i18n/uk.js';

/** An option of the access (ДП-7) a tab depends on. */
export type TabOption = 'queue' | 'widget' | 'api';

export const TAB_IDS = [
  'schedule',
  'floors',
  'education',
  'sport',
  'culture',
  'transport',
  'screens',
  'queue',
  'appearance',
  'languages',
  'integrations',
  'alerts',
  'users',
  'audit',
  'support',
  'widget',
  'api',
  'mailTemplates',
  'offlineNotify',
  'help',
] as const;
export type TabId = (typeof TAB_IDS)[number];

export interface TabDef {
  id: TabId;
  labelKey: MessageKey;
  /** Visibility only; the server enforces real permissions. */
  roles: readonly Role[];
  component: LazyExoticComponent<ComponentType>;
  /** The tab is hidden, and opens a notice, when the access has no such option. */
  option?: TabOption;
  /** Any of these options is enough to show the tab (it has several sections). */
  options?: readonly TabOption[];
  /** The tab belongs to a product the clinic has to have an open access to (ADR 0051). */
  product?: 'medical' | 'education' | 'sport' | 'culture' | 'transport';
  /** Only the menu item is hidden; the address `#/<id>` still opens the tab. */
  menu?: false;
}

const ADMIN: readonly Role[] = ['owner', 'admin'];
const STAFF: readonly Role[] = [...ADMIN, 'editor'];
const ALL: readonly Role[] = [...STAFF, 'viewer'];

const lazyTab = (load: () => Promise<{ default: ComponentType }>) => lazy(load);

export const TABS: readonly TabDef[] = [
  {
    id: 'schedule',
    product: 'medical',
    labelKey: 'tabs.schedule',
    roles: STAFF,
    component: lazyTab(() => import('../features/schedule/ScheduleTab.js')),
  },
  {
    id: 'floors',
    product: 'medical',
    labelKey: 'tabs.floors',
    roles: STAFF,
    component: lazyTab(() => import('../features/floors/FloorsTab.js')),
  },
  {
    id: 'education',
    labelKey: 'tabs.education',
    // Shown only to a clinic that has the product; the server enforces access and roles (ADR 0051).
    product: 'education',
    roles: ALL,
    component: lazyTab(() => import('../features/education/EducationTab.js')),
  },
  {
    id: 'sport',
    labelKey: 'tabs.sport',
    // Shown only to a club that has the product; the server enforces access and roles (ADR 0052).
    product: 'sport',
    roles: ALL,
    component: lazyTab(() => import('../features/sport/SportTab.js')),
  },
  {
    id: 'culture',
    labelKey: 'tabs.culture',
    // Shown only to a venue that has the product; the server enforces access and roles (ADR 0053).
    product: 'culture',
    roles: ALL,
    component: lazyTab(() => import('../features/culture/CultureTab.js')),
  },
  {
    id: 'transport',
    labelKey: 'tabs.transport',
    // Shown only to an operator that has the product; the server enforces access and roles (ADR 0054).
    product: 'transport',
    roles: ALL,
    component: lazyTab(() => import('../features/transport/TransportTab.js')),
  },
  {
    id: 'screens',
    labelKey: 'tabs.screens',
    roles: ALL,
    component: lazyTab(() => import('../features/screens/ScreensTab.js')),
  },
  {
    id: 'queue',
    product: 'medical',
    labelKey: 'tabs.queue',
    option: 'queue',
    // Everyone reads (the status), only the admin edits (the server decides).
    roles: ALL,
    component: lazyTab(() => import('../features/queue/QueueTab.js')),
  },
  {
    id: 'appearance',
    labelKey: 'tabs.appearance',
    roles: ALL,
    component: lazyTab(() => import('../features/appearance/AppearanceTab.js')),
  },
  {
    id: 'languages',
    labelKey: 'tabs.languages',
    // Everyone opens it: the editor translates doctors and floors, the viewer reads (server decides).
    roles: ALL,
    component: lazyTab(() => import('../features/languages/LanguagesTab.js')),
  },
  {
    id: 'integrations',
    labelKey: 'tabs.integrations',
    options: ['widget', 'api'],
    // Administrator only, as the widget and the API keys it gathers (ADR 0040, ADR 0043).
    roles: ADMIN,
    component: lazyTab(() => import('../features/integrations/IntegrationsTab.js')),
  },
  {
    id: 'alerts',
    labelKey: 'tabs.alerts',
    roles: ALL,
    component: lazyTab(() => import('../features/alerts/AlertsTab.js')),
  },
  {
    id: 'users',
    labelKey: 'tabs.users',
    roles: ADMIN,
    component: lazyTab(() => import('../features/users/UsersTab.js')),
  },
  {
    id: 'audit',
    labelKey: 'tabs.audit',
    roles: ADMIN,
    component: lazyTab(() => import('../features/audit/AuditTab.js')),
  },
  {
    id: 'support',
    labelKey: 'tabs.support',
    // Administrator only, reading included (ADR 0047).
    roles: ADMIN,
    component: lazyTab(() => import('../features/support/SupportTab.js')),
  },
  {
    id: 'widget',
    menu: false,
    labelKey: 'tabs.widget',
    option: 'widget',
    // Administrator only, reading included (ADR 0040 section 4).
    roles: ADMIN,
    component: lazyTab(() => import('../features/widget/WidgetTab.js')),
  },
  {
    id: 'api',
    menu: false,
    labelKey: 'tabs.api',
    option: 'api',
    // Administrator only, reading included (ADR 0043).
    roles: ADMIN,
    component: lazyTab(() => import('../features/api-keys/ApiKeysTab.js')),
  },
  {
    id: 'mailTemplates',
    menu: false,
    labelKey: 'tabs.mailTemplates',
    // Administrator only, reading included (ADR 0044).
    roles: ADMIN,
    component: lazyTab(() => import('../features/mail-templates/MailTemplatesTab.js')),
  },
  {
    id: 'offlineNotify',
    menu: false,
    labelKey: 'tabs.offlineNotify',
    // Administrator only, reading included (ADR 0046).
    roles: ADMIN,
    component: lazyTab(() => import('../features/offline-notify/OfflineNotifyTab.js')),
  },
  {
    id: 'help',
    menu: false,
    labelKey: 'tabs.help',
    // Every role reads the same published articles (ADR 0047).
    roles: ALL,
    component: lazyTab(() => import('../features/help/HelpTab.js')),
  },
];

/** A product tab stays out of the menu until the access says the clinic has the product. */
export const isProductOff = (
  tab: TabDef,
  access: {
    medical?: boolean | undefined;
    education?: boolean | undefined;
    sport?: boolean | undefined;
    culture?: boolean | undefined;
    transport?: boolean | undefined;
  } | null,
): boolean =>
  tab.product === 'medical'
    ? // The clinic tabs stay unless the access says there is no medical product (also while unknown).
      access?.medical === false
    : tab.product !== undefined && access?.[tab.product] !== true;

export const tabsFor = (role: Role): TabDef[] => TABS.filter((tab) => tab.roles.includes(role));

/**
 * Whether the access switches the tab's option off. `options` is null while unknown (not loaded,
 * failed): the tab stays, the server enforces the option anyway.
 */
export const isOptionOff = (tab: TabDef, options: readonly string[] | null): boolean => {
  if (options === null) return false;
  if (tab.options !== undefined) return !tab.options.some((o) => options.includes(o));
  return tab.option !== undefined && !options.includes(tab.option);
};
