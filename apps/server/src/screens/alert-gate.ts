// What the boards of an organization may show of the alerts (ДП-5, ADR 0021): only a CLOSED access
// turns them off; none, trial, active, past_due and suspended keep them. The alerts service itself
// knows nothing of the access (one shared poll for all clinics); the filter is on the way out.
// FAIL-OPEN: if the access cannot be read, the real alert is shown (a missed siren costs more than
// a shown one); only an explicit `closed` turns it off.
import { NO_ALERT } from '@medtablo/shared';
import { CLIENT_PRODUCT, type Entitlements } from '../platform/entitlements/index.js';
import type { AlertReader } from './player-state.js';

type Logger = { warn(o: unknown, m?: string): void };
const LOG_EVERY_MS = 60_000;

export function gateAlertsByAccess(
  alerts: AlertReader,
  entitlements: Entitlements,
  log?: Logger,
  now: () => number = Date.now,
): AlertReader {
  let lastLog = -Infinity;
  let failures = 0;
  return {
    async playerAlert(organizationId) {
      let closed = false;
      try {
        // Cached for 60 s and dropped by every change of an access (`invalidateEntitlements`).
        closed = (await entitlements.state(organizationId, CLIENT_PRODUCT)).status === 'closed';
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
      }
      return closed ? { ...NO_ALERT } : alerts.playerAlert(organizationId);
    },
  };
}
