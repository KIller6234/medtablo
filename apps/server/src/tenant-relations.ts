// What the tenant client (tenant.ts) may reach through relations. The query extension sees only the
// top-level model, so without these guards a relation walks straight past its scoping rules.

/** Every relation field of the schema and its target; tenant.relations.test.ts compares the two. */
export const RELATIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  Organization: {
    floors: 'Floor',
    doctors: 'Doctor',
    languages: 'Language',
    screens: 'Screen',
    screenGroups: 'ScreenGroup',
    users: 'User',
    sessions: 'Session',
    auditLogs: 'AuditLog',
    settings: 'Settings',
    logo: 'OrganizationLogo',
    background: 'OrganizationBackground',
    entitlements: 'Entitlement',
    branches: 'Branch',
    invitations: 'Invitation',
    passwordResetTokens: 'PasswordResetToken',
    widgetKeys: 'WidgetKey',
    apiKeys: 'ApiKey',
    mailTemplates: 'MailTemplate',
    offlineNotify: 'OfflineNotifySettings',
    offlineNotices: 'ScreenOfflineNotice',
    supportTickets: 'SupportTicket',
    supportMessages: 'SupportMessage',
    supportAttachments: 'SupportAttachment',
    customFields: 'CustomField',
    eduGroups: 'EduGroup',
    eduBells: 'EduBell',
    eduLessons: 'EduLesson',
    eduSubstitutions: 'EduSubstitution',
    eduHolidays: 'EduHoliday',
    eduSettings: 'EduSettings',
    sportVenues: 'SportVenue',
    sportSections: 'SportSection',
    sportSessions: 'SportSession',
    sportChanges: 'SportChange',
    sportHolidays: 'SportHoliday',
    sportSettings: 'SportSettings',
    cultureVenues: 'CultureVenue',
    cultureEvents: 'CultureEvent',
    cultureShows: 'CultureShow',
    cultureHolidays: 'CultureHoliday',
    cultureSettings: 'CultureSettings',
    transportStops: 'TransportStop',
    transportRoutes: 'TransportRoute',
    transportDepartures: 'TransportDeparture',
    transportChanges: 'TransportChange',
    transportHolidays: 'TransportHoliday',
    transportSettings: 'TransportSettings',
    partner: 'Partner',
    partnerAccruals: 'PartnerAccrual',
  },
  Partner: { organizations: 'Organization', users: 'PlatformUser', accruals: 'PartnerAccrual' },
  PartnerAccrual: { partner: 'Partner', organization: 'Organization' },
  WidgetKey: { organization: 'Organization' },
  ApiKey: { organization: 'Organization' },
  MailTemplate: { organization: 'Organization' },
  OfflineNotifySettings: { organization: 'Organization' },
  ScreenOfflineNotice: { organization: 'Organization', screen: 'Screen' },
  SupportTicket: {
    organization: 'Organization',
    messages: 'SupportMessage',
    attachments: 'SupportAttachment',
  },
  SupportMessage: {
    organization: 'Organization',
    ticket: 'SupportTicket',
    attachments: 'SupportAttachment',
  },
  SupportAttachment: {
    organization: 'Organization',
    ticket: 'SupportTicket',
    message: 'SupportMessage',
  },
  CustomField: { organization: 'Organization' },
  FieldSchema: { product: 'Product', revisions: 'FieldSchemaRevision' },
  FieldSchemaRevision: { schema: 'FieldSchema' },
  SupportNote: {},
  KbArticle: {},
  PlatformSetting: {},
  Invitation: { organization: 'Organization' },
  PasswordResetToken: { organization: 'Organization', user: 'User' },
  PlatformSetupToken: { platformUser: 'PlatformUser' },
  ApkRelease: {},
  AlertState: {},
  Branch: {
    organization: 'Organization',
    screens: 'Screen',
    floors: 'Floor',
    doctors: 'Doctor',
    eduGroups: 'EduGroup',
    eduBells: 'EduBell',
    eduLessons: 'EduLesson',
    eduSubstitutions: 'EduSubstitution',
    eduHolidays: 'EduHoliday',
    sportVenues: 'SportVenue',
    sportSections: 'SportSection',
    sportSessions: 'SportSession',
    sportChanges: 'SportChange',
    sportHolidays: 'SportHoliday',
    cultureVenues: 'CultureVenue',
    cultureEvents: 'CultureEvent',
    cultureShows: 'CultureShow',
    cultureHolidays: 'CultureHoliday',
    transportStops: 'TransportStop',
    transportRoutes: 'TransportRoute',
    transportDepartures: 'TransportDeparture',
    transportChanges: 'TransportChange',
    transportHolidays: 'TransportHoliday',
  },
  EduGroup: {
    organization: 'Organization',
    branch: 'Branch',
    lessons: 'EduLesson',
    substitutions: 'EduSubstitution',
    screens: 'Screen',
  },
  EduBell: { organization: 'Organization', branch: 'Branch' },
  EduLesson: { organization: 'Organization', branch: 'Branch', group: 'EduGroup' },
  EduSubstitution: { organization: 'Organization', branch: 'Branch', group: 'EduGroup' },
  EduHoliday: { organization: 'Organization', branch: 'Branch' },
  EduSettings: { organization: 'Organization' },
  SportVenue: {
    organization: 'Organization',
    branch: 'Branch',
    sessions: 'SportSession',
    changes: 'SportChange',
    screens: 'Screen',
  },
  SportSection: { organization: 'Organization', branch: 'Branch', sessions: 'SportSession' },
  SportSession: {
    organization: 'Organization',
    branch: 'Branch',
    section: 'SportSection',
    venue: 'SportVenue',
    changes: 'SportChange',
  },
  SportChange: {
    organization: 'Organization',
    branch: 'Branch',
    session: 'SportSession',
    venue: 'SportVenue',
  },
  SportHoliday: { organization: 'Organization', branch: 'Branch' },
  SportSettings: { organization: 'Organization' },
  CultureVenue: {
    organization: 'Organization',
    branch: 'Branch',
    shows: 'CultureShow',
    screens: 'Screen',
  },
  CultureEvent: { organization: 'Organization', branch: 'Branch', shows: 'CultureShow' },
  CultureShow: {
    organization: 'Organization',
    branch: 'Branch',
    event: 'CultureEvent',
    venue: 'CultureVenue',
  },
  CultureHoliday: { organization: 'Organization', branch: 'Branch' },
  CultureSettings: { organization: 'Organization' },
  TransportStop: {
    organization: 'Organization',
    branch: 'Branch',
    departures: 'TransportDeparture',
    screens: 'Screen',
  },
  TransportRoute: {
    organization: 'Organization',
    branch: 'Branch',
    departures: 'TransportDeparture',
  },
  TransportDeparture: {
    organization: 'Organization',
    branch: 'Branch',
    route: 'TransportRoute',
    stop: 'TransportStop',
    changes: 'TransportChange',
  },
  TransportChange: {
    organization: 'Organization',
    branch: 'Branch',
    departure: 'TransportDeparture',
  },
  TransportHoliday: { organization: 'Organization', branch: 'Branch' },
  TransportSettings: { organization: 'Organization' },
  OrganizationLogo: { organization: 'Organization' },
  OrganizationBackground: { organization: 'Organization' },
  Floor: { organization: 'Organization', branch: 'Branch', doctors: 'Doctor', screens: 'Screen' },
  Doctor: { organization: 'Organization', floor: 'Floor', branch: 'Branch' },
  Language: { organization: 'Organization' },
  Screen: {
    organization: 'Organization',
    floor: 'Floor',
    branch: 'Branch',
    group: 'ScreenGroup',
    eduGroup: 'EduGroup',
    sportVenue: 'SportVenue',
    cultureVenue: 'CultureVenue',
    transportStop: 'TransportStop',
    offlineNotice: 'ScreenOfflineNotice',
  },
  ScreenGroup: { organization: 'Organization', screens: 'Screen' },
  User: {
    organization: 'Organization',
    sessions: 'Session',
    passwordResetTokens: 'PasswordResetToken',
  },
  Session: { organization: 'Organization', user: 'User' },
  AuditLog: { organization: 'Organization' },
  Settings: { organization: 'Organization' },
  Product: { entitlements: 'Entitlement', fieldSchemas: 'FieldSchema' },
  Plan: { entitlements: 'Entitlement' },
  Entitlement: { organization: 'Organization', product: 'Product', plan: 'Plan' },
  PlatformUser: {
    sessions: 'PlatformSession',
    impersonationTickets: 'ImpersonationTicket',
    setupTokens: 'PlatformSetupToken',
    partner: 'Partner',
  },
  ImpersonationTicket: { platformUser: 'PlatformUser' },
  PlatformSession: { user: 'PlatformUser' },
};

/**
 * Platform tables (ADR 0017, 0019), refused by the tenant client. A relation leading away from one
 * reaches other organizations or platform secrets.
 */
export const PLATFORM_ONLY_MODELS: ReadonlySet<string> = new Set([
  'Product',
  'Plan',
  'PlatformUser',
  'PlatformSession',
  'ImpersonationTicket',
  'PlatformSetupToken',
  'ApkRelease',
  // КК-7, СА-8 (ADR 0047): internal notes of the team and the knowledge base (no organization).
  'SupportNote',
  'KbArticle',
  // СА-12 (ADR 0048): settings of the platform, secrets sealed; no organization.
  'PlatformSetting',
  // СФ-1, СА-9 (ADR 0049): the field schemas of the products and their revisions (no organization).
  'FieldSchema',
  'FieldSchemaRevision',
  // R2.2 (ADR 0039): the last known air-raid state of a provider REGION, shared by every clinic of
  // it. No organizationId on purpose; only the alerts poller (alerts/state-store.ts, plain client)
  // reads and writes it.
  'AlertState',
  // P6.3, P6.4 (ADR 0050): the partners and what is accrued to them. Never a clinic's own data.
  'Partner',
  'PartnerAccrual',
]);

const relationTarget = (model: string, key: string): string | undefined => {
  const relations = RELATIONS[model];
  return relations && Object.hasOwn(relations, key) ? relations[key] : undefined;
};

/** Keys of include/select/where/orderBy that nest further conditions on the same model. */
const NESTING_KEYS: ReadonlySet<string> = new Set([
  'AND',
  'OR',
  'NOT',
  'include',
  'select',
  'where',
  'orderBy',
  'some',
  'every',
  'none',
  'is',
  'isNot',
]);

/**
 * Checks include / select / where / orderBy / having at any depth (the fluent API arrives as a
 * select). Values of scalar fields are not walked, so JSON filters stay free.
 */
export function assertReadableRelations(model: string, node: unknown): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) assertReadableRelations(model, item);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (value === undefined) continue;
    const target = relationTarget(model, key);
    if (target) {
      if (PLATFORM_ONLY_MODELS.has(model)) {
        throw new Error(`Relation ${model}.${key} is not allowed through a tenant-scoped client`);
      }
      if (target === 'AuditLog') {
        // A relation read skips the actorType filter of the journal.
        throw new Error('The journal is read only through the AuditLog model: not allowed here');
      }
      assertReadableRelations(target, value);
    } else if (key === '_count') {
      // `_count: true` counts every relation of the model, forbidden ones included.
      const countsForbidden = PLATFORM_ONLY_MODELS.has(model) || model === 'Organization';
      if (value === true && countsForbidden) {
        throw new Error(`_count of every ${model} relation (journal included) is not allowed`);
      }
      assertReadableRelations(model, value);
    } else if (NESTING_KEYS.has(key)) {
      assertReadableRelations(model, value);
    }
  }
}

/**
 * No nested writes at all: create/connect/update/delete through a relation would skip the scoping of
 * the target model and could cross organizations. Only the top-level keys of a payload can be
 * relations then, so JSON columns are never inspected. Foreign keys are written as columns.
 */
export function assertNoRelationWrite(model: string, payload: unknown): void {
  for (const row of Array.isArray(payload) ? payload : [payload]) {
    if (!row || typeof row !== 'object') continue;
    for (const [key, value] of Object.entries(row)) {
      if (value !== undefined && relationTarget(model, key)) {
        throw new Error(
          `Writing the relation ${model}.${key} is not allowed through a tenant-scoped client`,
        );
      }
    }
  }
}
