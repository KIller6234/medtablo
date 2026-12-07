/**
 * Pathname of a request target, never trusting the raw string: strips the query, decodes
 * percent-escapes and removes the authority of an absolute-form target (`GET http://x/api/doctors`), which the router also accepts.
 */
export function pathnameOf(target: string): string {
  const abs = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*(\/[^?#]*)?/i.exec(target);
  const raw = abs ? (abs[1] ?? '/') : target.slice(0, target.search(/[?#]|$/));
  // The router decodes percent-escapes (`/%61pi/x` is `/api/x`): decide on the decoded path.
  try {
    return decodeURI(raw);
  } catch {
    return raw;
  }
}
