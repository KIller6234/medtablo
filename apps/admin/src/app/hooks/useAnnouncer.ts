import { useCallback, useEffect, useRef, useState } from 'react';

const GAP_MS = 60;

/**
 * Text for a `role="status"` live region. Announcing the same text twice still reads it twice:
 * the region is cleared first and filled on a later tick (an unchanged text is not announced).
 */
export function useAnnouncer(): { message: string; announce: (text: string) => void } {
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const announce = useCallback((text: string) => {
    clearTimeout(timer.current);
    setMessage('');
    if (!text) return;
    timer.current = setTimeout(() => setMessage(text), GAP_MS);
  }, []);

  return { message, announce };
}
