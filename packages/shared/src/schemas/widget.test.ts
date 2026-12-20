// ADR 0040: key format, query values, the clinic's list of sites and the height message.
import { describe, expect, it } from 'vitest';
import { PSL_RULES } from './embed-psl.js';
import {
  isWidgetHeightMessage,
  normalizeWidgetOrigin,
  parseWidgetOrigins,
  WIDGET_KEY_RE,
  widgetKeyCreateSchema,
  widgetQuerySchema,
  widgetSnippets,
} from './widget.js';

const OWN = ['display.itbells.app'];
const origin = (raw: string) => normalizeWidgetOrigin(raw, OWN, PSL_RULES);
const KEY = `wk_${'Ab3_-'.repeat(4)}xy`;

describe('widget key format', () => {
  it('wk_ + 22 base64url characters, nothing else', () => {
    expect(WIDGET_KEY_RE.test(KEY)).toBe(true);
    for (const bad of ['', 'wk_', KEY.slice(0, -1), `${KEY}a`, KEY.replace('_', '.'), ` ${KEY}`]) {
      expect(WIDGET_KEY_RE.test(bad), bad).toBe(false);
    }
  });
});

describe('query values', () => {
  it('defaults and fall-backs; nothing unknown survives', () => {
    expect(widgetQuerySchema.parse({})).toEqual({ zone: 'all', lang: 'uk', theme: 'light' });
    expect(widgetQuerySchema.parse({ zone: '2', lang: 'en', theme: 'contrast' })).toEqual({
      zone: 2,
      lang: 'en',
      theme: 'contrast',
    });
    expect(widgetQuerySchema.parse({ zone: '-1', lang: '<x>', theme: 'pink', x: 1 })).toEqual({
      zone: -1,
      lang: 'uk',
      theme: 'light',
    });
    expect(widgetQuerySchema.parse({ zone: ['1', '2'], lang: ['en'] })).toEqual({
      zone: 'all',
      lang: 'uk',
      theme: 'light',
    });
  });
});

describe('allowed sites', () => {
  it('accepts https hosts and *.host, normalized (punycode, lower case, no slash)', () => {
    expect(origin('https://Clinic.COM.ua/')).toEqual({ ok: true, origin: 'https://clinic.com.ua' });
    expect(origin('clinic.com.ua')).toEqual({ ok: true, origin: 'https://clinic.com.ua' });
    expect(origin('https://*.clinic.com.ua')).toEqual({
      ok: true,
      origin: 'https://*.clinic.com.ua',
    });
    expect(origin('https://лікарня.укр')).toMatchObject({ ok: true });
  });

  it('refuses everything that is not a public https host, and every header injection', () => {
    for (const bad of [
      'http://clinic.com.ua',
      'https://clinic.com.ua:8443',
      'https://clinic.com.ua/page',
      'https://u:p@clinic.com.ua',
      'https://10.0.0.1',
      'https://[::1]',
      'https://localhost',
      'https://*.com.ua',
      '*',
      "'self'",
      "'none'",
      'https://a.com; script-src *',
      'https://a.com\nX: y',
      'https://a.com https://b.com',
      "https://a.com'",
      'https://display.itbells.app',
      'https://other.itbells.app',
      'https://*.itbells.app',
      'data:',
      'https:',
      '',
    ]) {
      expect(origin(bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('a list: deduplicated, at most 10, the bad entries named', () => {
    const r = parseWidgetOrigins(['a.com.ua', 'https://a.com.ua', 'http://b.com'], OWN, PSL_RULES);
    expect(r.origins).toEqual(['https://a.com.ua']);
    expect(r.invalid).toEqual(['http://b.com']);
    const many = Array.from({ length: 11 }, (_, i) => `h${i}.com.ua`);
    expect(widgetKeyCreateSchema.safeParse({ allowedOrigins: many, consent: true }).success).toBe(
      false,
    );
  });
});

describe('height message', () => {
  const ok = { type: 'medtablo-widget:height', v: 1, key: KEY, height: 500 };
  it('accepts only the exact shape, this key and an integer height', () => {
    expect(isWidgetHeightMessage(ok, KEY)).toBe(true);
    for (const bad of [
      null,
      'x',
      { ...ok, type: 'x' },
      { ...ok, v: 2 },
      { ...ok, key: `${KEY}a` },
      { ...ok, height: '500' },
      { ...ok, height: 500.5 },
      { ...ok, height: Number.NaN },
    ]) {
      expect(isWidgetHeightMessage(bad, KEY), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('snippets', () => {
  it('script and plain iframe, both from the given origin', () => {
    const s = widgetSnippets({
      origin: 'https://display.itbells.app',
      key: KEY,
      zone: 'all',
      lang: 'uk',
      theme: 'light',
    });
    expect(s.script).toBe(
      `<script src="https://display.itbells.app/widget.js" data-key="${KEY}" data-zone="all" data-lang="uk" data-theme="light" async></script>`,
    );
    expect(s.iframe).toContain(
      `src="https://display.itbells.app/widget/${KEY}?zone=all&amp;lang=uk&amp;theme=light"`,
    );
    expect(s.iframe).toContain('sandbox="allow-scripts allow-same-origin"');
    expect(s.iframe).toContain('referrerpolicy="no-referrer"');
    expect(s.iframe).toContain('height="600"');
    for (const bad of ['allow-top-navigation', 'allow-popups', 'allow-forms']) {
      expect(s.iframe).not.toContain(bad);
    }
  });
});

describe('widgetSnippets title', () => {
  const at = (lang: string) =>
    widgetSnippets({ origin: 'https://a.ua', key: 'wk_x', zone: 'all', lang, theme: 'light' })
      .iframe;
  it('follows the language of the plain iframe', () => {
    expect(at('en')).toContain('title="Doctors’ schedule"');
    expect(at('uk')).toContain('title="Розклад лікарів"');
    expect(at('de')).toContain('title="Розклад лікарів"');
  });
});
