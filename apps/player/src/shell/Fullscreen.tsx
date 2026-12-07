import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n.js';

/** The button hides after this long without mouse movement. */
export const IDLE_MS = 10_000;

/** The Android wrapper (8.4) adds `MedTabloTV` to the user agent; `?client=android` is the same flag by URL. */
export const isAndroidApp = () =>
  /MedTabloTV/.test(navigator.userAgent) ||
  new URLSearchParams(window.location.search).get('client') === 'android';

/** Fullscreen API element, or an F11 window (`display-mode: fullscreen`; tests have no matchMedia). */
const inFullscreen = () =>
  !!document.fullscreenElement ||
  (typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: fullscreen)').matches);

/**
 * «На весь екран» + the F11 hint (task 8.1): a small pill in the bottom strip, left of the page
 * counter. Hidden in fullscreen, after 10 s without mouse movement (a key press or the mouse brings
 * it back; a focused button stays), without the Fullscreen API, and in the Android app.
 * `compact` drops the hint text (the sound mark takes the strip).
 */
export function FullscreenControl({ compact = false }: { compact?: boolean }) {
  const { t } = useI18n();
  const supported =
    !isAndroidApp() &&
    !!document.fullscreenEnabled &&
    typeof document.documentElement.requestFullscreen === 'function';
  const [full, setFull] = useState(inFullscreen);
  const [idle, setIdle] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!supported) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (box.current?.contains(document.activeElement)) return arm();
        setIdle(true);
      }, IDLE_MS);
    };
    const wake = () => {
      setIdle(false);
      arm();
    };
    const sync = () => {
      setFull(inFullscreen());
      wake();
    };
    wake();
    document.addEventListener('fullscreenchange', sync);
    window.addEventListener('resize', sync); // F11 changes the window size; the media query is re-read
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('fullscreenchange', sync);
      window.removeEventListener('resize', sync);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [supported]);
  if (!supported || full || idle) return null;
  const enter = () => {
    try {
      void Promise.resolve(document.documentElement.requestFullscreen()).catch(() => undefined);
    } catch {
      /* refused: the F11 hint still works */
    }
  };
  return (
    <div className="fs-ctl" ref={box}>
      <button
        type="button"
        className="fs-btn"
        onClick={enter}
        aria-describedby={compact ? undefined : 'fs-hint'}
      >
        {t('fullscreenBtn')}
      </button>
      {compact ? null : (
        <span id="fs-hint" className="fs-hint">
          {t('fullscreenHint')}
        </span>
      )}
    </div>
  );
}
