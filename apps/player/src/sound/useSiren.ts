import type { PlayerAlert } from '@medtablo/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAlertTransition, type AlertTransition } from '../alert/transition.js';
import { createWebAudio, type WebAudio } from './audio.js';
import { createSiren, type Siren } from './siren.js';

const GESTURES = ['pointerdown', 'click', 'keydown', 'touchstart'] as const;

/**
 * The siren of the board and the "sound is locked" state (tasks 6.5 and 8.2). `live` = the alert
 * comes from a network answer (never a cache). Returns `locked`: the browser blocks sound until a
 * first click, key or touch, which unlocks it for the rest of the page session. A Chromium WebView
 * with `mediaPlaybackRequiresUserGesture=false` starts running, so it is never locked there.
 * The sound is NOT muted in a hidden tab (a board's tab is not hidden on purpose; an alert must be heard).
 */
export function useSiren(
  alert: PlayerAlert | undefined,
  live: boolean,
  makeAudio: () => WebAudio | null = createWebAudio,
): { locked: boolean } {
  const [locked, setLocked] = useState(false);
  const sirenRef = useRef<Siren | null>(null);
  const audioRef = useRef<WebAudio | null>(null);

  useEffect(() => {
    const audio = makeAudio();
    audioRef.current = audio;
    if (!audio) return;
    const siren = createSiren({ audio });
    sirenRef.current = siren;
    const unlock = () => audio.unlock();
    let attached = false;
    // Listen for a gesture only while locked; once running, the listeners are gone.
    const update = () => {
      const isLocked = audio.locked();
      setLocked(isLocked);
      if (isLocked && !attached)
        for (const g of GESTURES) window.addEventListener(g, unlock, { passive: true });
      else if (!isLocked && attached)
        for (const g of GESTURES) window.removeEventListener(g, unlock);
      attached = isLocked;
    };
    update();
    const off = audio.onChange(update);
    return () => {
      if (attached) for (const g of GESTURES) window.removeEventListener(g, unlock);
      off();
      siren.stop();
      audio.close();
      sirenRef.current = audioRef.current = null;
    };
  }, []);

  useAlertTransition(
    alert,
    live,
    useCallback((t: AlertTransition) => sirenRef.current?.handle(t), []),
  );
  const running = alert !== undefined && alert.level !== 'none';
  const siren = alert?.siren === true;
  const seconds = alert?.sirenSeconds;
  useEffect(() => {
    if (live) sirenRef.current?.sync(running, siren, seconds);
  }, [running, siren, seconds, live]);
  return { locked };
}
