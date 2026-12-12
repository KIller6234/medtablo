// What the boards of an organization may show of the alerts (ДП-5, ADR 0021): only a CLOSED access
// turns them off; none, trial, active, past_due and suspended keep them. The alerts service itself
// knows nothing of the access (one shared poll for all clinics); the filter is on the way out.
// FAIL-OPEN: if the access cannot be read, the real alert is shown (a missed siren costs more than
// a shown one); only an explicit `closed` turns it off.
import { NO_ALERT, type SupportContact } from '@medtablo/shared';
import { CLIENT_PRODUCT, type Entitlements } from '../platform/entitlements/index.js';
import type { AlertReader } from './player-state.js';

type Logger = { warn(o: unknown, m?: string): void };
const LOG_EVERY_MS = 60_000;

/** The alert reader of the boards plus the closed flag (same cached access read, same fail-open). */
export type GatedAlertReader = AlertReader & {
  accessClosed(organizationId: string): Promise<boolean>;
};

export function gateAlertsByAccess(
  alerts: AlertReader,
  entitlements: Entitlements,
  log?: Logger,
  now: () => number = Date.now,
  support?: SupportContact,
): GatedAlertReader {
  let lastLog = -Infinity;
  let failures = 0;
  const isClosed = async (organizationId: string): Promise<boolean> => {
    try {
      // Cached for 60 s and dropped by every change of an access (`invalidateEntitlements`).
      return (await entitlements.state(organizationId, CLIENT_PRODUCT)).status === 'closed';
    } catch (err) {
      failures += 1;
      if (now() - lastLog >= LOG_EVERY_MS) {
        log?.warn(
          { err: (err as Error).name, failures },
          'alerts: could not read the access, showing the real alert',
        );
        lastLog = now();
        failures = 0;
      }
      return false;
    }
  };
  return {
    accessClosed: isClosed,
    ...(support ? { support } : {}),
    async playerAlert(organizationId) {
      return (await isClosed(organizationId))
        ? { ...NO_ALERT }
        : alerts.playerAlert(organizationId);
    },
  };
}
