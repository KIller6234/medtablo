import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/x',
  SESSION_SECRET: 's'.repeat(40),
  PUBLIC_URL: 'https://board.example.org',
};
const KEY = 'abcdef0123456789abcdef0123456789abcdef01'; // 40 chars, not a real key

describe('alerts configuration (Ukraine Alarm, ADR 0015)', () => {
  it('defaults: no key, the real API base, 30 s interval, 2 requests a minute', () => {
    const c = loadConfig({ NODE_ENV: 'test' });
    expect(c.alertsToken).toBeUndefined();
    expect(c.alertsTokenMalformed).toBe(false);
    expect(c.alertsApiBase).toBe('https://api.ukrainealarm.com');
    expect(c.alertsPollIntervalSec).toBe(30);
    expect(c.alertsMaxReqPerMin).toBe(2);
    expect(c.alertsLimitsClamped).toBe(false);
    expect(c.legacyAlertsTokenSet).toBe(false);
  });

  it('reads the key (trimmed) and a base URL override', () => {
    const c = loadConfig({
      NODE_ENV: 'test',
      UKRAINEALARM_TOKEN: `  ${KEY}  `,
      UKRAINEALARM_API_BASE: 'http://127.0.0.1:4010',
    });
    expect(c.alertsToken).toBe(KEY);
    expect(c.alertsApiBase).toBe('http://127.0.0.1:4010');
  });

  it('an empty key is "not set"', () => {
    expect(loadConfig({ NODE_ENV: 'test', UKRAINEALARM_TOKEN: '' }).alertsToken).toBeUndefined();
    expect(loadConfig({ NODE_ENV: 'test', UKRAINEALARM_TOKEN: '   ' }).alertsTokenMalformed).toBe(
      false,
    );
  });

  it.each([
    ['has space inside 0123456789'],
    ['short'],
    ['line\nbreak0123456789abcdef'],
    ['кирилиця0123456789кирилиця'],
    ['x'.repeat(129)],
    ['x'.repeat(15)],
  ])('a malformed key (%j) is ignored, not fatal (the schedule must still run)', (token) => {
    const c = loadConfig({ NODE_ENV: 'test', UKRAINEALARM_TOKEN: token });
    expect(c.alertsToken).toBeUndefined();
    expect(c.alertsTokenMalformed).toBe(true);
  });

  it('16 and 128 characters are accepted', () => {
    expect(loadConfig({ NODE_ENV: 'test', UKRAINEALARM_TOKEN: 'k'.repeat(16) }).alertsToken).toBe(
      'k'.repeat(16),
    );
    expect(loadConfig({ NODE_ENV: 'test', UKRAINEALARM_TOKEN: 'k'.repeat(128) }).alertsToken).toBe(
      'k'.repeat(128),
    );
  });

  it('the old provider variable is never used as a key; it is only detected for one warning', () => {
    const c = loadConfig({ NODE_ENV: 'test', ALERTS_TOKEN: KEY });
    expect(c.alertsToken).toBeUndefined();
    expect(c.legacyAlertsTokenSet).toBe(true);
    // once the new key is set there is nothing to warn about
    expect(
      loadConfig({ NODE_ENV: 'test', ALERTS_TOKEN: KEY, UKRAINEALARM_TOKEN: KEY.replace('a', 'b') })
        .legacyAlertsTokenSet,
    ).toBe(false);
  });

  it('the old base variable is ignored', () => {
    const c = loadConfig({ NODE_ENV: 'test', ALERTS_API_BASE: 'http://127.0.0.1:1' });
    expect(c.alertsApiBase).toBe('https://api.ukrainealarm.com');
  });

  describe('interval and request cap', () => {
    it('are read in range', () => {
      const c = loadConfig({
        NODE_ENV: 'test',
        UKRAINEALARM_POLL_INTERVAL_SEC: '45',
        UKRAINEALARM_MAX_REQ_PER_MIN: '3',
      });
      expect([c.alertsPollIntervalSec, c.alertsMaxReqPerMin, c.alertsLimitsClamped]).toEqual([
        45,
        3,
        false,
      ]);
    });
    it('below 20 s the interval is clamped (and flagged), above 300 s too', () => {
      const lo = loadConfig({ NODE_ENV: 'test', UKRAINEALARM_POLL_INTERVAL_SEC: '5' });
      expect([lo.alertsPollIntervalSec, lo.alertsLimitsClamped]).toEqual([20, true]);
      const hi = loadConfig({ NODE_ENV: 'test', UKRAINEALARM_POLL_INTERVAL_SEC: '9999' });
      expect(hi.alertsPollIntervalSec).toBe(300);
    });
    it('the cap is 1-6 per minute', () => {
      expect(
        loadConfig({ NODE_ENV: 'test', UKRAINEALARM_MAX_REQ_PER_MIN: '0' }).alertsMaxReqPerMin,
      ).toBe(1);
      expect(
        loadConfig({ NODE_ENV: 'test', UKRAINEALARM_MAX_REQ_PER_MIN: '60' }).alertsMaxReqPerMin,
      ).toBe(6);
    });
    it.each(['abc', '-5', '2.5', '1e3'])('%j falls back to the default and is flagged', (v) => {
      const c = loadConfig({
        NODE_ENV: 'test',
        UKRAINEALARM_POLL_INTERVAL_SEC: v,
        UKRAINEALARM_MAX_REQ_PER_MIN: v,
      });
      expect([c.alertsPollIntervalSec, c.alertsMaxReqPerMin, c.alertsLimitsClamped]).toEqual([
        30,
        2,
        true,
      ]);
    });
  });

  it('the API base must be a bare origin', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', UKRAINEALARM_API_BASE: 'http://x/path' })).toThrow(
      /UKRAINEALARM_API_BASE/,
    );
    expect(() => loadConfig({ NODE_ENV: 'test', UKRAINEALARM_API_BASE: 'ftp://x' })).toThrow(
      /UKRAINEALARM_API_BASE/,
    );
  });

  it('production accepts only an https base', () => {
    expect(() =>
      loadConfig({ ...prod, UKRAINEALARM_API_BASE: 'http://api.ukrainealarm.com' }),
    ).toThrow(/https/);
    expect(
      loadConfig({ ...prod, UKRAINEALARM_API_BASE: 'https://api.ukrainealarm.com' }).alertsApiBase,
    ).toBe('https://api.ukrainealarm.com');
  });

  it('production sends the key only to api.ukrainealarm.com unless the operator opts in', () => {
    expect(() => loadConfig({ ...prod, UKRAINEALARM_API_BASE: 'https://evil.example' })).toThrow(
      /api\.ukrainealarm\.com/,
    );
    // a look-alike and another port are not the pinned host
    expect(() =>
      loadConfig({ ...prod, UKRAINEALARM_API_BASE: 'https://api.ukrainealarm.com.evil.example' }),
    ).toThrow(/api\.ukrainealarm\.com/);
    expect(() =>
      loadConfig({ ...prod, UKRAINEALARM_API_BASE: 'https://api.ukrainealarm.com:8443' }),
    ).toThrow(/api\.ukrainealarm\.com/);
    expect(
      loadConfig({
        ...prod,
        UKRAINEALARM_API_BASE: 'https://mirror.example',
        UKRAINEALARM_API_BASE_ALLOW_CUSTOM: 'true',
      }).alertsApiBase,
    ).toBe('https://mirror.example');
    expect(() =>
      loadConfig({
        ...prod,
        UKRAINEALARM_API_BASE: 'http://mirror.example',
        UKRAINEALARM_API_BASE_ALLOW_CUSTOM: 'true',
      }),
    ).toThrow(/https/);
    // dev and test are free (a local fake)
    expect(
      loadConfig({ NODE_ENV: 'test', UKRAINEALARM_API_BASE: 'http://127.0.0.1:4010' })
        .alertsApiBase,
    ).toBe('http://127.0.0.1:4010');
  });

  it('error messages never contain the key', () => {
    const token = 'SECRET-TOKEN-VALUE-0123456789';
    try {
      loadConfig({ ...prod, UKRAINEALARM_TOKEN: token, UKRAINEALARM_API_BASE: 'http://x' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain(token);
    }
  });
});

describe('UKRAINEALARM_PROMOTE_OBLAST', () => {
  const read = (v?: string) =>
    loadConfig({ NODE_ENV: 'test', ...(v === undefined ? {} : { UKRAINEALARM_PROMOTE_OBLAST: v }) })
      .alertsPromoteOblast;
  it('is on by default and when empty, "false" switches it off, junk is refused', () => {
    expect([read(), read(''), read('true'), read('false')]).toEqual([true, true, true, false]);
    expect(() => read('off')).toThrow(/UKRAINEALARM_PROMOTE_OBLAST/);
  });
});
