// ADR 0029, residual risk 7: the allowlist is checked for the address we put into `src`, but a page
// inside the frame may redirect (or navigate itself) anywhere over https. A `frame-src` policy on the
// board document is checked by the browser for every navigation of a nested frame, redirects included,
// so the player adds one, listing exactly the allowlist. Policies only ever intersect with the one
// delivered in the headers (`frame-src https:`), so this can only narrow.
//
// A policy delivered by <meta> cannot be taken back, so what has been applied is remembered. When a
// later state has a different list (a host the applied policy does not cover, or one it still allows
// although the clinic removed it), the document is loaded again, once: a fresh document starts with no
// memory, and applies exactly the new list.

let applied: string[] | null = null;
let reloading = false;

/** `example.org` or `*.example.org` in ASCII; anything else (spaces, `;`, quotes, `*`) is not a source. */
const ENTRY_RE = /^(\*\.)?[a-z0-9.-]+$/;

/** CSP source expression for one allowlist entry, https only. */
const sourceOf = (entry: string): string => `https://${entry}`;

const covers = (have: readonly string[], entry: string): boolean => {
  if (have.includes(entry)) return true;
  // `*.a.org` covers `*.b.a.org` and `b.a.org`; a plain `a.org` covers only itself.
  const bare = entry.startsWith('*.') ? entry.slice(2) : entry;
  return have.some((h) => h.startsWith('*.') && bare.endsWith(h.slice(1)) && bare !== h.slice(2));
};

/**
 * Makes sure the document carries the `frame-src` policy of exactly this list.
 * `ready`: the frame may be created; `reload`: the document has to be loaded again (answered once);
 * `wait`: a reload is already on its way.
 */
export function ensureFrameSrcPolicy(allow: readonly string[]): 'ready' | 'reload' | 'wait' {
  if (reloading) return 'wait';
  const entries = allow.filter((e) => ENTRY_RE.test(e));
  if (applied !== null) {
    const same =
      entries.every((e) => covers(applied!, e)) && applied.every((e) => covers(entries, e));
    if (same) return 'ready';
    reloading = true;
    return 'reload';
  }
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = `frame-src ${entries.map(sourceOf).join(' ') || "'none'"}`;
  document.head.appendChild(meta);
  applied = entries;
  return 'ready';
}

/** Test seam: forget what was applied (a real page does that by reloading). */
export function resetFrameSrcPolicyForTests(): void {
  applied = null;
  reloading = false;
  for (const m of document.head.querySelectorAll('meta[http-equiv="Content-Security-Policy"]'))
    m.remove();
}
