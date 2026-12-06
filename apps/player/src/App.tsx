import { paletteOf, paletteVars } from '@medtablo/shared';
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Board } from './board/Board.js';
import { PairingScreen } from './pairing/PairingScreen.js';
import { createApi } from './session/api.js';
import {
  createPlayerSession,
  type PlayerSession,
  type SessionSnapshot,
} from './session/session.js';
import { createTokenStore } from './session/storage.js';
import { I18nProvider, i18nOf } from './i18n.js';
import { rotationOf, serverOffset, useRotation } from './rotation.js';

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
  // Which language is on screen right now: the rotation of the state, switched by the wall clock.
  const rotation = rotationOf(snap.state);
  // The slot comes from server time: device clock + the offset the session learned from a fresh
  // answer (`snap.clock`, outside the state so a clock reading never rebuilds the schedule).
  // Only a session that reports no clock (test doubles) falls back to the state's `serverTime`.
  const clockOffset = snap.clock?.offsetMs;
  const serverTime = snap.state?.serverTime;
  // TODO(5.2): drop the `serverTime` fallback when the cache source arrives (offset only from fresh answers).
  // Deliberate deps: a fallback offset is measured once per arriving state, not on every render.
  const offset = useMemo(
    () => clockOffset ?? serverOffset(serverTime, Date.now()),
    [clockOffset, clockOffset === undefined ? snap.state : null],
  );
  const clock = useCallback(() => Date.now() + offset, [offset]);
  const { code, step } = useRotation(rotation, clock);
  const cur = snap.state?.languages?.find((l) => l.code === code);
  // Memoised by what the language is made of, not by the state object: a refreshed schedule
  // does not rebuild the catalogue. Deliberate deps: `langKey` stands for `cur` (same code and
  // strings); the react-hooks lint plugin is not installed here, so there is no rule to silence.
  const langKey = `${code}\n${JSON.stringify(cur?.strings ?? null)}`;
  const i18n = useMemo(() => i18nOf(snap.state, code), [langKey]);
  const rotating = rotation.langs.length > 1 && snap.phase === 'board';
  useEffect(() => {
    document.documentElement.lang = i18n.code;
  }, [i18n.code]);
  const look = snap.phase === 'board' ? (snap.state?.look ?? null) : null;
  const vars = look ? (paletteVars(paletteOf(look.theme)) as CSSProperties) : undefined;
  return (
    <I18nProvider value={i18n}>
      <div
        className={look?.largeText ? 'stage upper' : 'stage'}
        style={vars}
        data-theme={look?.theme}
        lang={i18n.code}
        data-phase={rotating ? step % 2 : undefined}
      >
        {snap.phase === 'board' && snap.state ? (
          <Board state={snap.state} />
        ) : snap.phase === 'board' ? (
          <p className="boot" role="status">
            {i18n.t('loading')}
          </p>
        ) : (
          <PairingScreen code={snap.code} offline={snap.offline} />
        )}
      </div>
    </I18nProvider>
  );
}
