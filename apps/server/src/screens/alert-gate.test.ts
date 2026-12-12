import { NO_ALERT, type PlayerAlert } from '@medtablo/shared';
import { describe, expect, it } from 'vitest';
import type { Entitlements } from '../platform/entitlements/index.js';
import { gateAlertsByAccess } from './alert-gate.js';

const RED: PlayerAlert = { ...NO_ALERT, level: 'red', since: '2026-12-09T10:00:00.000Z' };
const alerts = { playerAlert: async () => RED };
const withStatus = (status: string | Error) =>
  ({
    state: async () => {
      if (status instanceof Error) throw status;
      return { status };
    },
  }) as unknown as Entitlements;

describe('gateAlertsByAccess', () => {
  it.each(['none', 'trial', 'active', 'past_due', 'suspended'])(
    '%s: the real alert, the access is not closed',
    async (status) => {
      const gate = gateAlertsByAccess(alerts, withStatus(status));
      expect((await gate.playerAlert('o')).level).toBe('red');
      expect(await gate.accessClosed('o')).toBe(false);
    },
  );

  it('closed: no alert and the closed flag', async () => {
    const gate = gateAlertsByAccess(alerts, withStatus('closed'));
    expect(await gate.playerAlert('o')).toEqual(NO_ALERT);
    expect(await gate.accessClosed('o')).toBe(true);
  });

  it('fail-open: an unreadable access shows the real alert and is not closed', async () => {
    const gate = gateAlertsByAccess(alerts, withStatus(new Error('db down')));
    expect((await gate.playerAlert('o')).level).toBe('red');
    expect(await gate.accessClosed('o')).toBe(false);
  });

  it('a not-started access after a closed one keeps the alert (R1.3): only closed turns it off', async () => {
    const future = new Date(Date.now() + 5 * 86_400_000);
    const gate = gateAlertsByAccess(alerts, {
      state: async () => ({ status: 'active', startsAt: future, endsAt: null }),
    } as unknown as Entitlements);
    expect((await gate.playerAlert('o')).level).toBe('red');
    expect(await gate.accessClosed('o')).toBe(false);
  });

  it('carries the support contact of the platform for the closed screen (R1.2)', () => {
    const support = { email: 'help@example.org', phone: '+380441234567' };
    expect(
      gateAlertsByAccess(alerts, withStatus('closed'), undefined, Date.now, support).support,
    ).toEqual(support);
    expect(gateAlertsByAccess(alerts, withStatus('closed')).support).toBeUndefined();
  });
});
