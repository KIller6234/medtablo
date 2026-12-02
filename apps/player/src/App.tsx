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
import { I18nProvider, i18nOf } from './i18n.js';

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
  // Memoised by what the language is made of, not by the state object: a refreshed schedule
  // does not rebuild the catalogue.
  const first = snap.state?.languages?.[0];
  const langKey = first ? `${first.code}\n${JSON.stringify(first.strings)}` : '';
  // Deliberate deps: `langKey` stands for `first` (same code and strings); the react-hooks lint
  // plugin is not installed here, so there is no rule to silence.
  const i18n = useMemo(() => i18nOf(first ? { languages: [first] } : null), [langKey]);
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
