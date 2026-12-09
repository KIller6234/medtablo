import { useEffect, useState } from 'react';

/**
 * The token of a mailed link (`#token=...`, a URL fragment: never sent to a server or in a Referer).
 * It is read once and removed from the address bar at once (history, bookmarks, shoulder surfing), and while the page is open no Referer is sent
 * anywhere. The page itself is also served with `Referrer-Policy: no-referrer` where the host sets it.
 */
export function useOneTimeToken(): string | null {
  const [token] = useState(() => {
    const value = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('token');
    return value && value.length <= 200 ? value : null;
  });
  useEffect(() => {
    window.history.replaceState(null, '', window.location.pathname);
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    document.head.append(meta);
    return () => meta.remove();
  }, []);
  return token;
}
