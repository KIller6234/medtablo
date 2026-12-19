// ADR 0029: the one function that decides which page may be framed on a board. Table driven, because a
// hole here is the central risk of the feature (the board CSP allows `frame-src https:` on purpose).
import { describe, expect, it } from 'vitest';
import {
  APPROX_RULES,
  clampEmbedSize,
  EMBED_LIMITS,
  EMBED_SIZE,
  embedUpdateSchema,
  isOwnHost,
  matchesAllow,
  normalizeAllowEntry,
  ownHostsOf,
  parseEmbedUrl,
  playerEmbed,
  playerEmbedContext,
  toEmbed,
  toUnicodeHost,
  validateEmbed,
  type EmbedErrorCode,
  type EmbedSettings,
} from './embed.js';
import { PSL_RULES } from './embed-psl.js';

const OWN = ownHostsOf([
  'https://display.itbells.app',
  'https://display.itbells.app/organization',
  'https://cabinet.example.net',
  undefined,
  'http://localhost:5173',
]);
const ALLOW = ['news.example.com', '*.clinic.org.ua', 'other.itbells.app'];
const ctx = { allow: ALLOW, own: OWN, rules: PSL_RULES };
const code = (input: string, c = ctx) => {
  const r = parseEmbedUrl(input, c);
  return r.ok ? 'ok' : r.code;
};

describe('ownHostsOf', () => {
  it('takes hosts of origins, drops ports, paths, duplicates and junk', () => {
    expect(OWN).toEqual(['display.itbells.app', 'cabinet.example.net', 'localhost']);
    expect(ownHostsOf(['not a url', '', null])).toEqual([]);
  });
});

describe('parseEmbedUrl: accepted', () => {
  it('normalizes: case, trailing dot, fragment dropped, query kept', () => {
    expect(parseEmbedUrl(' HTTPS://NEWS.Example.COM./Page?x=1#frag ', ctx)).toEqual({
      ok: true,
      url: 'https://news.example.com/Page?x=1',
      host: 'news.example.com',
    });
  });
  it('wildcard of any depth, not the apex', () => {
    expect(code('https://a.clinic.org.ua/')).toBe('ok');
    expect(code('https://a.b.c.clinic.org.ua/x')).toBe('ok');
    expect(code('https://clinic.org.ua/')).toBe('not_in_allowlist');
  });
  it('IDN: the unicode host is matched through punycode', () => {
    const ascii = new URL('https://пошта.укр').hostname;
    expect(ascii.startsWith('xn--')).toBe(true);
    expect(
      code('https://пошта.укр/сторінка', { allow: ['пошта.укр'], own: OWN, rules: PSL_RULES }),
    ).toBe('ok');
    expect(code(`https://${ascii}/`, { allow: ['пошта.укр'], own: OWN, rules: PSL_RULES })).toBe(
      'ok',
    );
  });
});

describe('parseEmbedUrl: refused', () => {
  const table: [string, string, EmbedErrorCode][] = [
    ['empty', '', 'empty'],
    ['blank', '   ', 'empty'],
    ['javascript:', 'javascript:alert(1)', 'scheme'],
    ['data:', 'data:text/html,<script>alert(1)</script>', 'scheme'],
    ['blob:', 'blob:https://news.example.com/abc', 'scheme'],
    ['file:', 'file:///etc/passwd', 'scheme'],
    ['http:', 'http://news.example.com/', 'scheme'],
    ['ftp:', 'ftp://news.example.com/', 'scheme'],
    ['protocol relative', '//news.example.com/', 'scheme'],
    ['no scheme', 'news.example.com', 'scheme'],
    ['port 8443', 'https://news.example.com:8443/', 'port'],
    ['port 443', 'https://news.example.com:443/', 'port'],
    ['empty port', 'https://news.example.com:/', 'port'],
    ['userinfo', 'https://user:pass@news.example.com/', 'userinfo'],
    ['userinfo trick', 'https://news.example.com@evil.com/', 'userinfo'],
    ['userinfo trick 2', 'https://good.com@evil.com', 'userinfo'],
    ['backslash host', 'https://news.example.com\\.evil.com/', 'invalid_url'],
    ['backslash at', 'https://evil.com\\@news.example.com/', 'invalid_url'],
    ['tab inside host', 'https://news.exa\tmple.com/', 'invalid_url'],
    ['newline inside', 'https://news.example.com/a\nb', 'invalid_url'],
    ['space inside', 'https://news.example.com/a b', 'invalid_url'],
    ['percent-encoded dot', 'https://news%2eexample.com/', 'invalid_url'],
    ['bidi override', 'https://news.example.com/\u202e', 'invalid_url'],
    ['empty authority', 'https:///news.example.com', 'invalid_url'],
    ['ipv4', 'https://127.0.0.1/', 'ip_literal'],
    ['public ipv4', 'https://8.8.8.8/', 'ip_literal'],
    ['decimal ip', 'https://2130706433/', 'ip_literal'],
    ['hex ip', 'https://0x7f.0.0.1/', 'ip_literal'],
    ['octal ip', 'https://0177.0.0.1/', 'ip_literal'],
    ['short ip', 'https://127.1/', 'ip_literal'],
    ['ipv6', 'https://[::1]/', 'ip_literal'],
    ['ipv6 mapped', 'https://[::ffff:127.0.0.1]/', 'ip_literal'],
    ['localhost', 'https://localhost/', 'reserved_host'],
    ['sub localhost', 'https://foo.localhost/', 'reserved_host'],
    ['single label', 'https://intranet/', 'reserved_host'],
    ['.local', 'https://printer.local/', 'reserved_host'],
    ['.internal', 'https://x.internal/', 'reserved_host'],
    ['.lan', 'https://x.lan/', 'reserved_host'],
    ['.home.arpa', 'https://x.home.arpa/', 'reserved_host'],
    ['.onion', 'https://x.onion/', 'reserved_host'],
    ['.test', 'https://x.test/', 'reserved_host'],
    ['.example', 'https://x.example/', 'reserved_host'],
    ['.invalid', 'https://x.invalid/', 'reserved_host'],
    ['our host', 'https://display.itbells.app/', 'own_host'],
    ['our registrable domain', 'https://itbells.app/', 'own_host'],
    ['our sibling subdomain', 'https://other.itbells.app/', 'own_host'],
    ['our other origin', 'https://cabinet.example.net/', 'own_host'],
    ['sibling of other origin', 'https://news.example.net/', 'own_host'],
    ['own host, www', 'https://www.itbells.app/', 'own_host'],
    ['not in list', 'https://evil.com/', 'not_in_allowlist'],
    ['bare entry is not a wildcard', 'https://www.news.example.com/', 'not_in_allowlist'],
    ['suffix trick', 'https://news.example.com.evil.com/', 'not_in_allowlist'],
    ['prefix trick', 'https://evilnews.example.com/', 'not_in_allowlist'],
    ['wildcard suffix trick', 'https://evilclinic.org.ua/', 'not_in_allowlist'],
    ['cyrillic lookalike', 'https://news.exаmple.com/', 'not_in_allowlist'],
    ['too long', `https://news.example.com/${'a'.repeat(EMBED_LIMITS.url)}`, 'too_long'],
  ];
  it.each(table)('%s', (_name, input, expected) => {
    expect(code(input)).toBe(expected);
  });

  it('our host stays refused even when an old allowlist names it', () => {
    expect(ALLOW).toContain('other.itbells.app');
    expect(code('https://other.itbells.app/')).toBe('own_host');
  });
  it('an empty allowlist matches nothing', () => {
    expect(code('https://news.example.com/', { allow: [], own: OWN, rules: PSL_RULES })).toBe(
      'not_in_allowlist',
    );
  });
  it('the board host of the player (location.hostname) is own too', () => {
    expect(
      code('https://tv.hospital.org/', {
        allow: ['tv.hospital.org'],
        own: ['tv.hospital.org'],
        rules: PSL_RULES,
      }),
    ).toBe('own_host');
    expect(
      code('https://www.hospital.org/', {
        allow: ['www.hospital.org'],
        own: ['tv.hospital.org'],
        rules: PSL_RULES,
      }),
    ).toBe('own_host');
  });
});

describe('normalizeAllowEntry', () => {
  it('normalizes case, spaces, trailing dot and wildcard', () => {
    expect(normalizeAllowEntry(' Example.COM ', OWN, PSL_RULES)).toMatchObject({
      ok: true,
      entry: 'example.com',
    });
    expect(normalizeAllowEntry('*.Example.com', OWN, PSL_RULES)).toMatchObject({
      ok: true,
      entry: '*.example.com',
      wildcard: true,
    });
    expect(normalizeAllowEntry('example.com.', OWN, PSL_RULES)).toMatchObject({
      ok: true,
      entry: 'example.com',
    });
  });
  it('shows both forms of an IDN entry', () => {
    const r = normalizeAllowEntry('*.Пошта.УКР', OWN, PSL_RULES);
    expect(r).toMatchObject({ ok: true, unicode: '*.пошта.укр' });
    expect(r.ok && r.entry.startsWith('*.xn--')).toBe(true);
  });
  const bad: [string, EmbedErrorCode][] = [
    ['', 'bad_entry'],
    ['   ', 'bad_entry'],
    ['https://example.com', 'bad_entry'],
    ['example.com/path', 'bad_entry'],
    ['example.com:443', 'bad_entry'],
    ['user@example.com', 'bad_entry'],
    ['*example.com', 'bad_entry'],
    ['a.*.example.com', 'bad_entry'],
    ['*.*.example.com', 'bad_entry'],
    ['*.', 'bad_entry'],
    ['ex ample.com', 'bad_entry'],
    ['ex_ample.com', 'bad_entry'],
    ['[::1]', 'bad_entry'],
    ['exa%6dple.com', 'bad_entry'],
    ['a'.repeat(EMBED_LIMITS.entry + 1), 'too_long'],
    ['*.com', 'public_suffix'],
    ['*.ua', 'public_suffix'],
    ['*.com.ua', 'public_suffix'],
    ['*.co.uk', 'public_suffix'],
    ['*.github.io', 'public_suffix'],
    ['com.ua', 'public_suffix'],
    ['localhost', 'reserved_host'],
    ['*.localhost', 'reserved_host'],
    ['intranet', 'reserved_host'],
    ['x.printer.local', 'reserved_host'],
    ['*.corp.internal', 'reserved_host'],
    ['127.0.0.1', 'ip_literal'],
    ['2130706433', 'ip_literal'],
    ['0x7f.1', 'ip_literal'],
    ['*.itbells.app', 'own_host'],
    ['itbells.app', 'own_host'],
    ['display.itbells.app', 'own_host'],
    ['www.itbells.app', 'own_host'],
    ['*.cabinet.example.net', 'own_host'],
  ];
  it.each(bad)('refuses %j as %s', (entry, expected) => {
    const r = normalizeAllowEntry(entry, OWN, PSL_RULES);
    expect(r.ok ? 'ok' : r.code).toBe(expected);
  });
});

describe('matchesAllow', () => {
  it('exact, wildcard, apex, depth, case', () => {
    expect(matchesAllow('example.com', ['example.com'])).toBe(true);
    expect(matchesAllow('www.example.com', ['example.com'])).toBe(false);
    expect(matchesAllow('www.example.com', ['*.example.com'])).toBe(true);
    expect(matchesAllow('a.b.example.com', ['*.example.com'])).toBe(true);
    expect(matchesAllow('example.com', ['*.example.com'])).toBe(false);
    expect(matchesAllow('evilexample.com', ['*.example.com'])).toBe(false);
    expect(matchesAllow('example.com.evil.com', ['*.example.com'])).toBe(false);
    expect(matchesAllow('WWW.Example.com', ['*.example.com'])).toBe(true);
    expect(matchesAllow('x.com', [])).toBe(false);
  });
});

describe('isOwnHost', () => {
  it('the host, its registrable domain and every sibling; unrelated hosts are not', () => {
    expect(isOwnHost('display.itbells.app', OWN, PSL_RULES)).toBe(true);
    expect(isOwnHost('itbells.app', OWN, PSL_RULES)).toBe(true);
    expect(isOwnHost('a.b.itbells.app', OWN, PSL_RULES)).toBe(true);
    expect(isOwnHost('itbells.app.evil.com', OWN, PSL_RULES)).toBe(false);
    expect(isOwnHost('notitbells.app', OWN, PSL_RULES)).toBe(false);
    expect(isOwnHost('localhost', OWN, PSL_RULES)).toBe(true);
    expect(isOwnHost('sub.localhost', OWN, PSL_RULES)).toBe(false);
  });
});

describe('toUnicodeHost', () => {
  it('decodes punycode labels and leaves ascii alone', () => {
    for (const host of ['пошта.укр', 'münchen.de', 'bücher.example.com', '日本語.jp']) {
      expect(toUnicodeHost(new URL(`https://${host}`).hostname)).toBe(host);
    }
    expect(toUnicodeHost('example.com')).toBe('example.com');
    expect(toUnicodeHost('xn--@@@.com')).toBe('xn--@@@.com');
  });
});

const base = {
  enabled: true,
  url: 'https://news.example.com/a',
  placement: 'right' as const,
  sizePct: 30,
  allow: ['news.example.com'],
};

describe('embedUpdateSchema (shape) and validateEmbed (meaning)', () => {
  it('accepts a good body and refuses unknown keys, the server-owned probe, bad ranges', () => {
    expect(embedUpdateSchema.safeParse(base).success).toBe(true);
    expect(embedUpdateSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(
      embedUpdateSchema.safeParse({ ...base, probe: { state: 'ok', at: new Date().toISOString() } })
        .success,
    ).toBe(false);
    expect(embedUpdateSchema.safeParse({ ...base, sizePct: 0 }).success).toBe(false);
    expect(embedUpdateSchema.safeParse({ ...base, sizePct: 101 }).success).toBe(false);
    expect(embedUpdateSchema.safeParse({ ...base, sizePct: 30.5 }).success).toBe(false);
    expect(embedUpdateSchema.safeParse({ ...base, placement: 'left' }).success).toBe(false);
    expect(
      embedUpdateSchema.safeParse({ ...base, allow: Array(21).fill('a.example.com') }).success,
    ).toBe(false);
    expect(embedUpdateSchema.safeParse({ ...base, url: 'x'.repeat(2049) }).success).toBe(false);
  });

  it('normalizes the allowlist (order kept, duplicates dropped) and the url', () => {
    const r = validateEmbed(
      {
        ...base,
        url: ' HTTPS://News.Example.com/a#x',
        allow: ['News.example.com', 'news.example.com.', '*.clinic.org.ua'],
      },
      OWN,
      PSL_RULES,
    );
    expect(r).toEqual({
      ok: true,
      value: {
        ...base,
        url: 'https://news.example.com/a',
        allow: ['news.example.com', '*.clinic.org.ua'],
      },
    });
  });
  it('an enabled block needs an address; a disabled empty one is fine', () => {
    expect(validateEmbed({ ...base, url: '' }, OWN, PSL_RULES)).toMatchObject({ ok: false });
    expect(
      validateEmbed({ ...base, enabled: false, url: '', allow: [] }, OWN, PSL_RULES),
    ).toMatchObject({
      ok: true,
    });
  });
  it('an address outside the allowlist is refused when enabled, tolerated when switched off', () => {
    const outside = { ...base, url: 'https://elsewhere.org/' };
    expect(validateEmbed(outside, OWN, PSL_RULES)).toMatchObject({
      ok: false,
      issues: [{ path: 'url', code: 'not_in_allowlist' }],
    });
    expect(validateEmbed({ ...outside, enabled: false }, OWN, PSL_RULES)).toMatchObject({
      ok: true,
    });
  });
  it('a hostile address is refused even when switched off', () => {
    for (const url of [
      'javascript:alert(1)',
      'https://display.itbells.app/',
      'https://127.0.0.1/',
    ]) {
      expect(validateEmbed({ ...base, enabled: false, url }, OWN, PSL_RULES)).toMatchObject({
        ok: false,
      });
    }
  });
  it('reports the index of a bad entry', () => {
    expect(
      validateEmbed({ ...base, allow: ['news.example.com', '*.com'] }, OWN, PSL_RULES),
    ).toMatchObject({
      ok: false,
      issues: [{ path: 'allow.1', code: 'public_suffix' }],
    });
    expect(
      validateEmbed({ ...base, allow: ['news.example.com', 'itbells.app'] }, OWN, PSL_RULES),
    ).toMatchObject({
      ok: false,
      issues: [{ path: 'allow.1', code: 'own_host' }],
    });
  });
});

describe('toEmbed (stored value, any junk)', () => {
  it('falls back per part', () => {
    expect(toEmbed(undefined)).toEqual({
      enabled: false,
      url: '',
      placement: 'right',
      sizePct: 30,
      allow: [],
    });
    expect(toEmbed('x')).toMatchObject({ enabled: false });
    const r = toEmbed({
      enabled: true,
      url: 5,
      placement: 'left',
      sizePct: 999,
      allow: ['a.example.com', 7, 'b.example.com'],
      probe: { state: 'blocked', at: '2026-12-18T10:00:00.000Z', reason: 'x-frame-options' },
    });
    expect(r).toEqual({
      enabled: true,
      url: '',
      placement: 'right',
      sizePct: 30,
      allow: ['a.example.com', 'b.example.com'],
      probe: { state: 'blocked', at: '2026-12-18T10:00:00.000Z', reason: 'x-frame-options' },
    });
  });
  it('drops a malformed probe', () => {
    expect(toEmbed({ ...base, probe: { state: 'weird', at: 'x' } }).probe).toBeUndefined();
  });
});

describe('playerEmbed (what a board gets)', () => {
  const stored = {
    ...base,
    probe: { state: 'ok' as const, at: '2026-12-18T10:00:00.000Z', reason: 'secret detail' },
  };
  it('is absent when off, empty or hostile (own host, off the list)', () => {
    expect(playerEmbed({ ...stored, enabled: false }, OWN, PSL_RULES)).toBeUndefined();
    expect(playerEmbed({ ...stored, url: '' }, OWN, PSL_RULES)).toBeUndefined();
    expect(
      playerEmbed({ ...stored, url: 'https://display.itbells.app/' }, OWN, PSL_RULES),
    ).toBeUndefined();
    expect(playerEmbed({ ...stored, allow: [] }, OWN, PSL_RULES)).toBeUndefined();
  });
  it('carries the address, layout, allowlist and the probe state without the technical reason', () => {
    expect(playerEmbed(stored, OWN, PSL_RULES)).toEqual({
      url: 'https://news.example.com/a',
      placement: 'right',
      sizePct: 30,
      allow: ['news.example.com'],
      ownDomains: expect.any(Array),
      probe: { state: 'ok', at: '2026-12-18T10:00:00.000Z' },
    });
    const noProbe: EmbedSettings = { ...stored };
    delete noProbe.probe;
    expect(playerEmbed(noProbe, OWN, PSL_RULES)).not.toHaveProperty('probe');
  });
});

describe('APPROX_RULES (what the board uses instead of the 110 KB list)', () => {
  const approx = { allow: ['news.example.com'], own: OWN, rules: APPROX_RULES };
  it('never denies LESS than the real list on our hosts and domain', () => {
    const hosts = [
      'display.itbells.app',
      'itbells.app',
      'other.itbells.app',
      'a.b.itbells.app',
      'cabinet.example.net',
      'news.example.net',
      'localhost',
    ];
    for (const h of hosts) {
      expect(isOwnHost(h, OWN, PSL_RULES)).toBe(true);
      expect(isOwnHost(h, OWN, APPROX_RULES), h).toBe(true);
    }
    for (const h of ['itbells.app.evil.com', 'notitbells.app', 'sub.localhost']) {
      expect(isOwnHost(h, OWN, APPROX_RULES), h).toBe(false);
    }
  });
  it('on a multi-label suffix it denies the whole suffix (over-denial is the safe direction)', () => {
    const own = ['tv.hospital.com.ua'];
    expect(isOwnHost('www.hospital.com.ua', own, PSL_RULES)).toBe(true);
    expect(isOwnHost('other.com.ua', own, PSL_RULES)).toBe(false);
    expect(isOwnHost('other.com.ua', own, APPROX_RULES)).toBe(true);
  });
  it('still refuses everything else of the shared rules', () => {
    for (const url of [
      'javascript:alert(1)',
      'http://news.example.com/',
      'https://news.example.com:8443/',
      'https://u@news.example.com/',
      'https://127.0.0.1/',
      'https://display.itbells.app/',
      'https://itbells.app/',
      'https://evil.example.org/',
    ]) {
      expect(parseEmbedUrl(url, approx).ok, url).toBe(false);
    }
    expect(parseEmbedUrl('https://news.example.com/x', approx)).toMatchObject({ ok: true });
  });
  it('an ip is never "registrable"', () => {
    expect(APPROX_RULES.registrable('127.0.0.1')).toBeNull();
    expect(APPROX_RULES.registrable('localhost')).toBeNull();
  });
});

describe('size by place (round 2)', () => {
  it('right 20-30, bottom 20-35, default 30', () => {
    expect(EMBED_SIZE).toEqual({
      right: { min: 20, max: 30 },
      bottom: { min: 20, max: 35 },
      default: 30,
    });
  });
  it.each([
    ['right', 19, 20],
    ['right', 20, 20],
    ['right', 31, 30],
    ['right', 99, 30],
    ['bottom', 36, 35],
    ['bottom', 35, 35],
    ['bottom', 2, 20],
  ] as const)('clamp %s %i -> %i', (place, n, want) => {
    expect(clampEmbedSize(place, n)).toBe(want);
  });
  const body = (placement: 'right' | 'bottom', sizePct: number) => ({
    enabled: true,
    url: 'https://news.example.com/a',
    placement,
    sizePct,
    allow: ['news.example.com'],
  });
  it('the server refuses a size outside the range of the chosen place', () => {
    const bad = validateEmbed(embedUpdateSchema.parse(body('right', 35)), OWN, PSL_RULES);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.issues[0]).toEqual({ path: 'sizePct', code: 'bad_size' });
    expect(validateEmbed(embedUpdateSchema.parse(body('bottom', 35)), OWN, PSL_RULES).ok).toBe(
      true,
    );
    expect(validateEmbed(embedUpdateSchema.parse(body('right', 30)), OWN, PSL_RULES).ok).toBe(true);
  });
  it('a stored value outside the range is read as the nearest bound (no crash, no migration)', () => {
    expect(toEmbed({ ...body('right', 50) }).sizePct).toBe(30);
    expect(toEmbed({ ...body('bottom', 50) }).sizePct).toBe(35);
    expect(toEmbed({ ...body('right', 5) }).sizePct).toBe(20);
  });
  it('playerEmbed names the registrable domains of our hosts for the board', () => {
    const stored = toEmbed(body('right', 30));
    const own = ownHostsOf(['https://display.itbells.com.ua']);
    expect(playerEmbed(stored, own, PSL_RULES)?.ownDomains).toEqual(['itbells.com.ua']);
  });
  it('playerEmbedContext: with domains it denies exactly them; without, the approximation', () => {
    const real = playerEmbedContext(['itbells.com.ua'], 'display.itbells.com.ua');
    expect(code('https://clinic.com.ua/', { allow: ['clinic.com.ua'], ...real })).toBe('ok');
    expect(code('https://x.itbells.com.ua/', { allow: ['x.itbells.com.ua'], ...real })).toBe(
      'own_host',
    );
    const approx = playerEmbedContext(undefined, 'display.itbells.com.ua');
    expect(code('https://clinic.com.ua/', { allow: ['clinic.com.ua'], ...approx })).not.toBe('ok');
  });
});
