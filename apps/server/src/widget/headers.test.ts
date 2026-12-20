// ADR 0040 section 5: the headers of the widget page are built from parsed https hosts only.
import { describe, expect, it } from 'vitest';
import { widgetPageCsp } from './headers.js';

const ancestors = (csp: string) => /frame-ancestors ([^;]*)$/.exec(csp)![1]!;

describe('widgetPageCsp', () => {
  it('is the fixed policy plus the clinic list', () => {
    expect(widgetPageCsp(['https://a.com.ua', 'https://*.b.com'])).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://a.com.ua https://*.b.com",
    );
  });

  it('is `none` for an empty list', () => {
    expect(ancestors(widgetPageCsp([]))).toBe("'none'");
  });

  it('never lets self, *, a scheme or an injection through, whatever is stored', () => {
    const hostile = [
      "'self'",
      '*',
      'https:',
      'https://*',
      'http://a.com',
      'https://a.com; script-src *',
      'https://a.com https://evil.com',
      'https://a.com\r\nX-Evil: 1',
      "https://a.com'",
      'data:',
    ];
    expect(ancestors(widgetPageCsp(hostile))).toBe("'none'");
    const mixed = widgetPageCsp([...hostile, 'https://ok.com']);
    expect(ancestors(mixed)).toBe('https://ok.com');
    expect(mixed.split(';')).toHaveLength(9);
  });
});
