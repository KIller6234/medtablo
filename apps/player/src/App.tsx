import { paletteOf, paletteVars } from '@medtablo/shared';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Board } from './board/Board.js';
import { PairingScreen } from './pairing/PairingScreen.js';
import { createApi } from './session/api.js';
import {
  createPlayerSession,
  type PlayerSession,
  type SessionSnapshot,
} from './session/session.js';
import { createTokenStore } from './session/storage.js';
import { uk } from './i18n.js';

export function App({ session: injected }: { session?: PlayerSession }) {
  const session = useMemo(
    () => injected ?? createPlayerSession({ api: createApi(), store: createTokenStore() }),
    [injected],
  );
  const [snap, setSnap] = useState<SessionSnapshot>({
    phase: 'loading',
    code: null,
    state: null,
    offline: false,
  });
  useEffect(() => {
    const unsub = session.subscribe(setSnap);
    session.start();
    return () => {
      unsub();
      session.stop();
    };
  }, [session]);

  // The look (theme, large letters) comes with the schedule; before pairing the stage keeps the
  // blue defaults of styles.css.
  const look = snap.phase === 'board' ? (snap.state?.look ?? null) : null;
  const vars = look ? (paletteVars(paletteOf(look.theme)) as CSSProperties) : undefined;
  return (
    <div
      className={look?.largeText ? 'stage upper' : 'stage'}
      style={vars}
      data-theme={look?.theme}
    >
      {snap.phase === 'board' && snap.state ? (
        <Board state={snap.state} />
      ) : snap.phase === 'board' ? (
        <p className="boot" role="status">
          {uk.loading}
        </p>
      ) : (
        <PairingScreen code={snap.code} offline={snap.offline} />
      )}
    </div>
  );
}
