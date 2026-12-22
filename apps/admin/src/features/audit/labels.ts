// Journal rows in plain Ukrainian. Unknown actions or entities keep their raw name, so nothing is
// ever hidden from the journal.
import { roleSchema, type AuditItem } from '@medtablo/shared';
import { t, tf, type MessageKey } from '../../i18n/uk.js';

const ACTIONS: Record<string, MessageKey> = {
  login: 'audit.actions.login',
  logout: 'audit.actions.logout',
  login_failed: 'audit.actions.loginFailed',
  login_locked: 'audit.actions.loginLocked',
  pair: 'audit.actions.pair',
  reorder: 'audit.actions.reorder',
  'screen.bulk_move': 'audit.actions.screenBulkMove',
  'screen.bulk_group': 'audit.actions.screenBulkGroup',
  'screen.bulk_unpair': 'audit.actions.screenBulkUnpair',
  import: 'audit.actions.import',
  'import-preview': 'audit.actions.importPreview',
  logo_update: 'audit.actions.logoUpdate',
  logo_delete: 'audit.actions.logoDelete',
  role_change: 'audit.actions.roleChange',
  ownership_transfer: 'audit.actions.ownershipTransfer',
  password_reset: 'audit.actions.passwordReset',
  password_change: 'audit.actions.passwordChange',
  password_change_failed: 'audit.actions.passwordChangeFailed',
  password_change_locked: 'audit.actions.passwordChangeLocked',
  'widget.key.create': 'audit.actions.widgetCreate',
  'widget.key.update': 'audit.actions.widgetUpdate',
  'widget.key.revoke': 'audit.actions.widgetRevoke',
  'widget.key.regenerate': 'audit.actions.widgetRegenerate',
  'mailtemplate.update': 'audit.actions.mailTemplateUpdate',
  'mailtemplate.reset': 'audit.actions.mailTemplateReset',
  'offlinenotify.update': 'audit.actions.offlineNotifyUpdate',
  'support.ticket_create': 'audit.actions.supportTicketCreate',
  'support.message': 'audit.actions.supportMessage',
  'apikey.create': 'audit.actions.apiKeyCreate',
  'apikey.regenerate': 'audit.actions.apiKeyRegenerate',
  'apikey.revoke': 'audit.actions.apiKeyRevoke',
  alert_start: 'audit.actions.alertStart',
  alert_change: 'audit.actions.alertChange',
  alert_end: 'audit.actions.alertEnd',
  email_change: 'audit.actions.emailChange',
  email_change_failed: 'audit.actions.emailChangeFailed',
  email_change_locked: 'audit.actions.emailChangeLocked',
  'invitation.create': 'audit.actions.invitationCreate',
  'invitation.revoke': 'audit.actions.invitationRevoke',
  'invitation.accept': 'audit.actions.invitationAccept',
  'password.reset.request': 'audit.actions.resetRequest',
  'password.reset.confirm': 'audit.actions.resetConfirm',
  'support.session_start': 'audit.actions.supportStart',
  'support.session_end': 'audit.actions.supportEnd',
  'entitlement.status_auto': 'audit.actions.accessAutoStatus',
  'entitlement.expiry_notice': 'audit.actions.accessNotice',
  'entitlement.expiry_notice_failed': 'audit.actions.accessNoticeFailed',
  'entitlement.expiry_notice_refused': 'audit.actions.accessNoticeRefused',
};

const VERBS: Record<string, MessageKey> = {
  create: 'audit.verbs.create',
  update: 'audit.verbs.update',
  delete: 'audit.verbs.delete',
};

/** Accusative case: it follows «Додано / Змінено / Видалено». */
const ENTITIES: Record<string, MessageKey> = {
  doctor: 'audit.entities.doctor',
  floor: 'audit.entities.floor',
  screen: 'audit.entities.screen',
  'screen-group': 'audit.entities.screenGroup',
  user: 'audit.entities.user',
  language: 'audit.entities.language',
  'language-strings': 'audit.entities.languageStrings',
  'language-translations': 'audit.entities.languageTranslations',
  'language-import': 'audit.entities.languageImport',
  'lang-rotation': 'audit.entities.langRotation',
  'alerts-settings': 'audit.entities.alertsSettings',
  'queue-settings': 'audit.entities.queueSettings',
  appearance: 'audit.entities.appearance',
  organization: 'audit.entities.organization',
  branding: 'audit.entities.branding',
  widget: 'audit.entities.widget',
  'api-key': 'audit.entities.apiKey',
  'mail-template': 'audit.entities.mailTemplate',
  'offline-notify': 'audit.entities.offlineNotify',
};

export function actionLabel({ action, entity }: AuditItem): string {
  const fixed = ACTIONS[action];
  if (fixed) return t(fixed);
  // Routes without their own entity name journal the plural path segment.
  const name = entity ?? '';
  const known = ENTITIES[name] ?? ENTITIES[name.replace(/s$/, '')];
  const verb = VERBS[action];
  return `${verb ? t(verb) : action} ${known ? t(known) : name}`.trim();
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};

const roleName = (v: unknown): string => {
  const role = roleSchema.safeParse(v);
  return role.success ? t(`roles.${role.data}`) : String(v);
};

/** The few facts worth showing next to an action; request routes and ids stay out. */
export function detailsText({ details, entity }: AuditItem): string {
  const d = record(details);
  const out: string[] = [];
  if (typeof d.login === 'string') out.push(d.login);
  if (typeof d.email === 'string') out.push(d.email);
  if (typeof d.role === 'string') out.push(roleName(d.role));
  else if (d.role) {
    const { from, to } = record(d.role);
    out.push(`${roleName(from)} → ${roleName(to)}`);
  }
  if (d.level === 'red') out.push(t('audit.levelRed'));
  if (d.level === 'yellow') out.push(t('audit.levelYellow'));
  if (d.source === 'test') out.push(t('audit.sourceTest'));
  if (entity === 'floor' && typeof d.number === 'number') out.push(`№ ${d.number}`);
  if (typeof d.code === 'string') out.push(d.code);
  if (entity === 'screen-group' && typeof d.name === 'string') out.push(d.name);
  if (entity === 'screen' && typeof d.count === 'number') {
    out.push(tf('audit.screenCount', { n: d.count }));
  }
  if (entity === 'widget' && typeof d.tail === 'string') {
    out.push(typeof d.oldTail === 'string' ? `…${d.oldTail} → …${d.tail}` : `…${d.tail}`);
    if (Array.isArray(d.allowedOrigins)) out.push(...d.allowedOrigins.map(String));
  }
  if (entity === 'mail-template' && typeof d.kind === 'string') {
    out.push(`${d.kind}/${String(d.lang)}`);
  }
  if (entity === 'offline-notify' && typeof d.thresholdMin === 'number') {
    out.push(
      d.enabled === true
        ? tf('audit.offlineNotifyOn', { n: d.thresholdMin })
        : t('audit.offlineNotifyOff'),
    );
  }
  if (entity === 'api-key' && typeof d.prefix === 'string') {
    out.push(typeof d.oldPrefix === 'string' ? `${d.oldPrefix}… → ${d.prefix}…` : `${d.prefix}…`);
  }
  return out.join(', ');
}

export function actorLabel(actor: string): string {
  if (actor === 'system') return t('audit.system');
  if (actor === 'server-cli') return t('audit.serverCli');
  return actor;
}

const KYIV = new Intl.DateTimeFormat('uk-UA', {
  timeZone: 'Europe/Kyiv',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export const kyivTime = (iso: string): string => KYIV.format(new Date(iso));
