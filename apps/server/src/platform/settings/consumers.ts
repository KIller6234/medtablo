// СА-12 (ADR 0048): how the rest of the server reads the platform settings. The priority is the
// same everywhere: a value set in the superadmin wins; when it is not set, the environment of the
// server (the way it was before) is used. No value is logged here.
import type { SettingKey } from '@medtablo/shared';
import type { SmtpConfig } from '../../config.js';
import type { PlatformSettings } from './store.js';

type Reader = Pick<PlatformSettings, 'peek'> & Partial<Pick<PlatformSettings, 'rows'>>;

const DEFAULT_PORT = 587;

/**
 * The SMTP server to use. The superadmin's mail group counts only when it has a host AND a sender
 * (as the environment does); then it is taken as a whole, so the host of the superadmin is never
 * paired with the password of SMTP_PASS. Otherwise SMTP_* of the environment, or undefined (console).
 */
export function resolveSmtp(
  settings: Reader,
  env: SmtpConfig | undefined,
  /** Told the key name when a stored password cannot be opened (never silently sent without it). */
  onUnreadable?: (key: SettingKey) => void,
): SmtpConfig | undefined {
  const host = settings.peek('mail.host');
  const from = settings.peek('mail.from');
  if (host && from) {
    // "Set, but it does not open": using the host without its password would try to sign in
    // as nobody. The environment stays in charge until the password is entered again.
    if (settings.rows?.().get('mail.password')?.unreadable) {
      onUnreadable?.('mail.password');
      return env;
    }
    const port = Number(settings.peek('mail.port') ?? DEFAULT_PORT);
    return {
      host,
      port: Number.isInteger(port) ? port : DEFAULT_PORT,
      user: settings.peek('mail.user'),
      pass: settings.peek('mail.password'),
      from,
    };
  }
  return env;
}

/** The Ukraine Alarm key: the superadmin's, else UKRAINEALARM_TOKEN (already checked by the config). */
export const resolveAlertsToken = (settings: Reader, env: string | undefined): string | undefined =>
  settings.peek('alerts.token') ?? env;
