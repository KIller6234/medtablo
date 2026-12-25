import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ACCESS_REFUSED_EVENT } from '../../api/client.js';
import { getAccess, type AccessInfo } from './api.js';

export const AccessContext = createContext<AccessInfo | null>(null);
/** True until the first answer (or failure) of /api/access: the product of the clinic is not known yet. */
export const AccessPendingContext = createContext(false);

/**
 * The own access of the clinic, fetched once for the whole cabinet (banner, option tabs). A failed
 * or unexpected answer is `null`: the cabinet works and the server enforces everything anyway.
 */
export function AccessProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<AccessInfo | null>(null);
  const [pending, setPending] = useState(true);

  useEffect(() => {
    let ctl = new AbortController();
    const load = () => {
      ctl.abort();
      ctl = new AbortController();
      getAccess(ctl.signal).then(
        (next) => {
          setInfo(next);
          setPending(false);
        },
        // A failure is not a reason to wait: fail open, the server enforces everything.
        (error: unknown) => {
          if (!(error instanceof DOMException && error.name === 'AbortError')) setPending(false);
        },
      );
    };
    load();
    // A write refused as view-only means the access changed under us: ask again.
    window.addEventListener(ACCESS_REFUSED_EVENT, load);
    return () => {
      window.removeEventListener(ACCESS_REFUSED_EVENT, load);
      ctl.abort();
    };
  }, []);

  return (
    <AccessPendingContext.Provider value={pending}>
      <AccessContext.Provider value={info}>{children}</AccessContext.Provider>
    </AccessPendingContext.Provider>
  );
}

export const useAccess = (): AccessInfo | null => useContext(AccessContext);

export const useAccessPending = (): boolean => useContext(AccessPendingContext);
