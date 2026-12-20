// @vitest-environment jsdom
// What the board reports about its device (P3.8): the platform and the APK version from the UA.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appVersion, clientKind } from './config.js';

const ua = (value: string) => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(value);
afterEach(() => vi.restoreAllMocks());

describe('device of the board', () => {
  it('a browser', () => {
    ua('Mozilla/5.0 (Windows NT 10.0) Chrome/120');
    expect([clientKind(), appVersion()]).toEqual(['browser', undefined]);
  });

  it('the Android app, old (no version) and new', () => {
    const spy = ua('Mozilla/5.0 (Linux; Android 9) MedTabloTV/1');
    expect([clientKind(), appVersion()]).toEqual(['android', undefined]);
    spy.mockReturnValue('x MedTabloTV/1 MedTabloApp/0.2.0');
    expect([clientKind(), appVersion()]).toEqual(['android', '0.2.0']);
  });

  it.each([`MedTabloApp/${'1'.repeat(33)}`, 'MedTabloApp/<b>', 'MedTabloApp/'])(
    'ignores %s',
    (token) => {
      ua(`x MedTabloTV/1 ${token}`);
      expect(appVersion()).toBeUndefined();
    },
  );
});
