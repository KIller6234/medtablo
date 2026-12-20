// Headers of the widget page (ADR 0040 section 5). The `frame-ancestors` list is the one exception to
// `'none'` of every other path: it is built only from parsed `https` hosts, never `'self'`, never `*`
// (with the board's iframe block, ADR 0029, either would be a way around `'none'`).

/** `https://host` or `https://*.host`: letters, digits, hyphens and dots only (punycode for IDN). */
const ANCESTOR_RE = /^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function widgetPageCsp(origins: readonly string[]): string {
  const list = origins.filter((o) => ANCESTOR_RE.test(o));
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${list.length > 0 ? list.join(' ') : "'none'"}`,
  ].join('; ');
}
