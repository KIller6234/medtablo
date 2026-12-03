import { useCallback, useEffect, useRef, useState } from 'react';
import { useAnnouncer } from '../../app/hooks/useAnnouncer.js';
import { describeSaveError, payloadBytes, type SaveProblem } from './saveError.js';

export type SaveOutcome<T> = { ok: true; value: T } | { ok: false; problem: SaveProblem };

/**
 * One save at a time per editor tab; the status text goes to a polite live region. After a 429 the
 * save stays held back for the `Retry-After` seconds (`waiting`), so a repeated click cannot extend
 * the limit.
 */
export function useSaveFlow() {
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<SaveProblem | null>(null);
  const { message, announce } = useAnnouncer();
  const busyRef = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const run = useCallback(
    async <T>(send: () => Promise<T>, body: unknown): Promise<SaveOutcome<T>> => {
      busyRef.current = true;
      setBusy(true);
      setProblem(null);
      try {
        return { ok: true, value: await send() };
      } catch (err) {
        const p = describeSaveError(err, { payloadBytes: payloadBytes(body) });
        setProblem(p);
        if (p.kind === 'rateLimited' && p.retryAfter) {
          clearTimeout(timer.current);
          setWaiting(true);
          timer.current = setTimeout(() => setWaiting(false), p.retryAfter * 1000);
        }
        return { ok: false, problem: p };
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  return { busy, waiting, busyRef, problem, setProblem, message, announce, run };
}
