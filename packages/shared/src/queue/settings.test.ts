import { describe, expect, it } from 'vitest';
import {
  parseFieldPath,
  parseQueueUrl,
  queueSettingsWriteSchema,
  toQueueSettings,
} from './settings.js';

const ok = {
  enabled: true,
  url: 'https://queue.clinic.ua/api/calls',
  intervalSec: 10,
  listField: 'data.calls',
  ticketField: 'ticket',
  cabinetField: 'cabinet',
};

describe('parseFieldPath', () => {
  it('accepts dotted names, indexes and unicode letters', () => {
    expect(parseFieldPath('')).toEqual([]);
    expect(parseFieldPath('data.calls.0.номер')).toEqual(['data', 'calls', '0', 'номер']);
  });
  it.each([
    '__proto__',
    'a.constructor',
    'prototype.x',
    'a..b',
    'a.',
    ' a',
    'a-b c',
    'a[0]',
    'x'.repeat(41),
    'a.b.c.d.e.f.g',
  ])('rejects %j', (p) => expect(parseFieldPath(p)).toBeNull());
});

describe('parseQueueUrl', () => {
  it('accepts http(s) without credentials', () => {
    expect(parseQueueUrl('https://a.example/x?y=1')).not.toBeNull();
    expect(parseQueueUrl('http://10.0.0.5:8080/')).not.toBeNull(); // policy is the server's job
  });
  it.each([
    '',
    'ftp://a.example',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://u:p@a.example/',
    'https://u@a.example/',
    'not a url',
    'https://' + 'a'.repeat(2100),
  ])('rejects %j', (u) => expect(parseQueueUrl(u)).toBeNull());
});

describe('queueSettingsWriteSchema', () => {
  it('accepts a valid body', () => {
    expect(queueSettingsWriteSchema.safeParse(ok).success).toBe(true);
  });
  it('interval is 5..30', () => {
    for (const v of [4, 31, 0, 10.5, -1, NaN])
      expect(queueSettingsWriteSchema.safeParse({ ...ok, intervalSec: v }).success, String(v)).toBe(
        false,
      );
    for (const v of [5, 30])
      expect(queueSettingsWriteSchema.safeParse({ ...ok, intervalSec: v }).success).toBe(true);
  });
  it('enabled needs an address; disabled may be empty', () => {
    expect(queueSettingsWriteSchema.safeParse({ ...ok, url: '' }).success).toBe(false);
    expect(queueSettingsWriteSchema.safeParse({ ...ok, enabled: false, url: '' }).success).toBe(
      true,
    );
  });
  it('ticket and cabinet fields are required; list may be empty', () => {
    expect(queueSettingsWriteSchema.safeParse({ ...ok, ticketField: '' }).success).toBe(false);
    expect(queueSettingsWriteSchema.safeParse({ ...ok, cabinetField: ' ' }).success).toBe(false);
    expect(queueSettingsWriteSchema.safeParse({ ...ok, listField: '' }).success).toBe(true);
    expect(queueSettingsWriteSchema.safeParse({ ...ok, listField: '__proto__' }).success).toBe(
      false,
    );
  });
  it('key is set-only, printable ASCII, not together with clearKey', () => {
    expect(queueSettingsWriteSchema.safeParse({ ...ok, apiKey: 'abcd1234efgh' }).success).toBe(
      true,
    );
    for (const k of [
      'short',
      'has space in it',
      'кирилиця-ключ-12345',
      'a'.repeat(513),
      'line\nbreak12345',
    ])
      expect(queueSettingsWriteSchema.safeParse({ ...ok, apiKey: k }).success, k).toBe(false);
    expect(
      queueSettingsWriteSchema.safeParse({ ...ok, apiKey: 'abcd1234efgh', clearKey: true }).success,
    ).toBe(false);
    expect(queueSettingsWriteSchema.safeParse({ ...ok, clearKey: true }).success).toBe(true);
  });
});

describe('toQueueSettings', () => {
  it('falls back per field and never enables without an address', () => {
    expect(toQueueSettings(null)).toMatchObject({ enabled: false, url: '', intervalSec: 10 });
    expect(toQueueSettings({ ...ok, intervalSec: 999, ticketField: '__proto__' })).toMatchObject({
      intervalSec: 10,
      ticketField: 'ticket',
      listField: 'data.calls',
    });
    expect(toQueueSettings({ enabled: true, url: '' }).enabled).toBe(false);
    expect(toQueueSettings({ ...ok, keyEnc: 'x' })).not.toHaveProperty('keyEnc');
  });
});
