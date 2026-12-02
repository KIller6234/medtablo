import { useCallback, useEffect, useRef, useState } from 'react';

const GAP_MS = 60;

/**
 * Text for a `role="status"` live region. Announcing the same text twice still reads it twice:
 * the region is cleared first and filled on a later tick (an unchanged text is not announced).
 */
export function useAnnouncer(): {
  message: string;
  /** True for a prompt that is only read aloud (not a result to show on screen). */
  quiet: boolean;
  announce: (text: string, opts?: { quiet?: boolean }) => void;
} {
  const [message, setMessage] = useState('');
  const [quiet, setQuiet] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const announce = useCallback((text: string, opts?: { quiet?: boolean }) => {
    clearTimeout(timer.current);
    setMessage('');
    if (!text) return;
    timer.current = setTimeout(() => {
      setQuiet(opts?.quiet === true);
      setMessage(text);
    }, GAP_MS);
  }, []);

  return { message, quiet, announce };
}
