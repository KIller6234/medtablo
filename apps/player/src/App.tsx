import { useEffect, useMemo, useState } from 'react';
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

  return (
    <div className="stage">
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
