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

describe('the product of the screen decides (ADR 0021, 0056)', () => {
  const PRODUCTS = ['medical', 'education', 'sport', 'culture', 'transport'] as const;
  /** Status per product; a product that is not listed has no access at all. */
  const byProduct = (map: Record<string, string>) =>
    ({
      state: async (_org: string, product: string) => ({ status: map[product] ?? 'none' }),
    }) as unknown as Entitlements;

  it.each(PRODUCTS)(
    '%s: closed turns the alerts off for a screen of that template only',
    async (p) => {
      const gate = gateAlertsByAccess(alerts, byProduct({ medical: 'active', [p]: 'closed' }));
      expect(await gate.accessClosed('o', p)).toBe(true);
      expect(await gate.playerAlert('o', p)).toEqual(NO_ALERT);
      // The other boards of the same clinic keep their alerts (a closed medical access ends only boards without an access of their own).
      if (p !== 'medical') {
        for (const other of PRODUCTS.filter((x) => x !== p && x !== 'medical')) {
          expect(await gate.accessClosed('o', other)).toBe(false);
        }
        expect(await gate.accessClosed('o', 'medical')).toBe(false);
        expect((await gate.playerAlert('o', 'medical')).level).toBe('red');
      }
    },
  );

  it.each(PRODUCTS)('%s: every other status keeps the real alert', async (p) => {
    for (const status of ['trial', 'active', 'past_due', 'suspended']) {
      const gate = gateAlertsByAccess(alerts, byProduct({ [p]: status }));
      expect(await gate.accessClosed('o', p)).toBe(false);
      expect((await gate.playerAlert('o', p)).level).toBe('red');
    }
  });

  it('a clinic with only a closed education access: the education board is closed, with no alert', async () => {
    const gate = gateAlertsByAccess(alerts, byProduct({ education: 'closed' }));
    expect(await gate.accessClosed('o', 'education')).toBe(true);
    expect(await gate.playerAlert('o', 'education')).toEqual(NO_ALERT);
  });

  it('without a product the answer is the medical one, as it always was', async () => {
    const gate = gateAlertsByAccess(alerts, byProduct({ medical: 'closed', education: 'active' }));
    expect(await gate.accessClosed('o')).toBe(true);
    expect(await gate.playerAlert('o')).toEqual(NO_ALERT);
  });

  it('a board of a product the clinic never had still ends with a closed medical access', async () => {
    const gate = gateAlertsByAccess(alerts, byProduct({ medical: 'closed' }));
    expect(await gate.accessClosed('o', 'sport')).toBe(true);
    // ...but never because of a product that is simply not bought while the medical one is open.
    const open = gateAlertsByAccess(alerts, byProduct({ medical: 'active' }));
    expect(await open.accessClosed('o', 'sport')).toBe(false);
  });

  it('fail-open for every product', async () => {
    const gate = gateAlertsByAccess(alerts, withStatus(new Error('db down')));
    for (const p of PRODUCTS) expect(await gate.accessClosed('o', p)).toBe(false);
  });
});
