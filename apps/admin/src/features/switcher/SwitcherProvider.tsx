import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BRANCH_REFUSED_EVENT, setActiveBranch } from '../../api/client.js';
import { switcherEnabled } from './flag.js';
import { getSwitcher, type Selection, type SwitcherInfo } from './api.js';
import { loadSelection, saveSelection } from './storage.js';

interface SwitcherState {
  info: SwitcherInfo;
  select: (next: Partial<Selection>) => void;
}

const SwitcherContext = createContext<SwitcherState | null>(null);

/**
 * The product and branch lists of the cabinet (КК-3) and the current choice. A failed answer is
 * `null`: the cabinet works without a switcher and the server enforces access anyway.
 */
export function SwitcherProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const [info, setInfo] = useState<SwitcherInfo | null>(null);
  const infoRef = useRef(info);
  infoRef.current = info;

  // Only the latest request may set the state: a slower, older answer is dropped.
  const latest = useRef<AbortController | null>(null);
  const ask = useCallback(
    (hint: Parameters<typeof getSwitcher>[0]) => {
      latest.current?.abort();
      const ctl = new AbortController();
      latest.current = ctl;
      getSwitcher(hint, ctl.signal).then(
        (answer) => {
          if (latest.current !== ctl) return;
          // Set before the state: the pages that re-load because of it must already send the branch.
          setActiveBranch(answer.selected.branchId);
          setInfo(answer);
          if (answer.selected.productCode) saveSelection(userId, answer.selected);
        },
        // The cabinet works without a switcher and the server enforces access anyway.
        () => undefined,
      );
    },
    [userId],
  );

  useEffect(() => {
    if (!switcherEnabled()) return;
    ask(loadSelection(userId));
    // The rights changed under an open cabinet: drop the branch and take what the server offers.
    const again = () => {
      const productCode = infoRef.current?.selected.productCode;
      ask(productCode ? { productCode } : {});
    };
    window.addEventListener(BRANCH_REFUSED_EVENT, again);
    return () => {
      window.removeEventListener(BRANCH_REFUSED_EVENT, again);
      latest.current?.abort();
      setActiveBranch(null);
    };
  }, [userId, ask]);

  // The server answers with the choice it accepts (a product change may change the branch list).
  const select = useCallback(
    (next: Partial<Selection>) => {
      const cur = infoRef.current?.selected;
      if (!cur) return;
      ask(
        next.productCode !== undefined && next.productCode !== cur.productCode
          ? { productCode: next.productCode, ...(next.branchId ? { branchId: next.branchId } : {}) }
          : { productCode: cur.productCode, branchId: next.branchId ?? null },
      );
    },
    [ask],
  );

  const value = useMemo(() => (info ? { info, select } : null), [info, select]);
  return <SwitcherContext.Provider value={value}>{children}</SwitcherContext.Provider>;
}

export const useSwitcher = (): SwitcherState | null => useContext(SwitcherContext);
