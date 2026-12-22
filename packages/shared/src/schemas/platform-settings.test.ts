import { describe, expect, it } from 'vitest';
import {
  PLATFORM_SETTINGS,
  SETTING_GROUPS,
  isSettingKey,
  settingDef,
  validateSettingValue,
  settingsPatchSchema,
} from './platform-settings.js';

const ok = (key: string, value: string) => validateSettingValue(key, value);

describe('platform settings registry', () => {
  it('has unique keys, every group is used, and the secrets are exactly the five expected ones', () => {
    const keys = PLATFORM_SETTINGS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const g of SETTING_GROUPS) expect(PLATFORM_SETTINGS.some((s) => s.group === g)).toBe(true);
    expect(
      PLATFORM_SETTINGS.filter((s) => s.secret)
        .map((s) => s.key)
        .sort(),
    ).toEqual(['alerts.token', 'mail.password', 'payment.apiKey', 'telegram.botToken']);
  });

  it('knows its keys and nothing else (also not inherited names)', () => {
    expect(isSettingKey('seller.name')).toBe(true);
    for (const bad of ['', 'toString', '__proto__', 'constructor', 'seller.NAME']) {
      expect(isSettingKey(bad), bad).toBe(false);
    }
    expect(settingDef('mail.password')?.secret).toBe(true);
  });

  it('validates the requisites', () => {
    expect(ok('seller.iban', 'UA21 3223 1300 0002 6007 2335 6600 1')).toEqual({
      ok: true,
      value: 'UA213223130000026007233566001',
    });
    expect(ok('seller.iban', 'UA213223130000026007233566002').ok).toBe(false);
    expect(ok('seller.iban', 'DE89370400440532013000').ok).toBe(false);
    expect(ok('seller.taxId', '12345678').ok).toBe(true);
    expect(ok('seller.taxId', '1234567890').ok).toBe(true);
    expect(ok('seller.taxId', '12345').ok).toBe(false);
    expect(ok('seller.taxId', '1234567a').ok).toBe(false);
    expect(ok('seller.supportEmail', 'help@example.org').ok).toBe(true);
    expect(ok('seller.supportEmail', 'not an email').ok).toBe(false);
    expect(ok('seller.supportPhone', '+380 44 123-45-67').ok).toBe(true);
    expect(ok('seller.supportPhone', 'call me').ok).toBe(false);
    expect(ok('seller.publicUrl', 'https://display.example.org').ok).toBe(true);
    expect(ok('seller.publicUrl', 'http://display.example.org').ok).toBe(false);
    expect(ok('seller.publicUrl', 'https://user:pw@display.example.org').ok).toBe(false);
    expect(ok('seller.name', 'ТОВ «Приклад»')).toEqual({ ok: true, value: 'ТОВ «Приклад»' });
  });

  it('trims and normalises text, refuses control and bidi characters and long values', () => {
    expect(ok('seller.name', '  ТОВ  ')).toEqual({ ok: true, value: 'ТОВ' });
    expect(ok('seller.name', 'a\u202Eb').ok).toBe(false);
    expect(ok('seller.name', 'a\nb').ok).toBe(false);
    expect(ok('seller.name', 'я'.repeat(201)).ok).toBe(false);
    expect(ok('seller.name', '   ').ok).toBe(false);
  });

  it('validates the mail settings', () => {
    expect(ok('mail.host', 'smtp.example.org').ok).toBe(true);
    expect(ok('mail.host', 'smtp example').ok).toBe(false);
    expect(ok('mail.port', '587').ok).toBe(true);
    expect(ok('mail.port', '0').ok).toBe(false);
    expect(ok('mail.port', '70000').ok).toBe(false);
    expect(ok('mail.port', '58.7').ok).toBe(false);
    expect(ok('mail.from', 'МедТабло <noreply@example.org>').ok).toBe(false);
    expect(ok('mail.from', 'noreply@example.org').ok).toBe(true);
    expect(ok('mail.password', 'p@ss word with spaces').ok).toBe(true);
    expect(ok('mail.password', 'line\nbreak').ok).toBe(false);
    expect(ok('mail.password', 'x'.repeat(513)).ok).toBe(false);
  });

  it('validates the keys of the external services without echoing the value', () => {
    expect(ok('alerts.token', 'a'.repeat(16)).ok).toBe(true);
    expect(ok('alerts.token', 'a'.repeat(15)).ok).toBe(false);
    expect(ok('alerts.token', `${'a'.repeat(10)} ${'b'.repeat(10)}`).ok).toBe(false);
    expect(ok('telegram.botToken', `123456789:${'A'.repeat(35)}`).ok).toBe(true);
    expect(ok('telegram.botToken', 'nope').ok).toBe(false);
    expect(ok('payment.apiKey', 'k'.repeat(8)).ok).toBe(true);
    const bad = validateSettingValue('payment.apiKey', 'sh ort');
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain('sh ort');
  });

  it('the patch takes plain keys only, strictly, with a reason', () => {
    const base = { reason: 'нові реквізити' };
    expect(
      settingsPatchSchema.safeParse({
        ...base,
        values: { 'seller.name': 'ТОВ', 'seller.iban': null },
      }).success,
    ).toBe(true);
    expect(settingsPatchSchema.safeParse({ ...base, values: {} }).success).toBe(false);
    expect(
      settingsPatchSchema.safeParse({ ...base, values: { 'mail.password': 'x' } }).success,
    ).toBe(false);
    expect(settingsPatchSchema.safeParse({ ...base, values: { unknown: 'x' } }).success).toBe(
      false,
    );
    expect(
      settingsPatchSchema.safeParse({ ...base, values: { 'seller.name': 'x' }, extra: 1 }).success,
    ).toBe(false);
    expect(settingsPatchSchema.safeParse({ values: { 'seller.name': 'x' } }).success).toBe(false);
  });
});
