import { paletteOf, paletteVars } from '@medtablo/shared';
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type CSSProperties,
} from 'react';
import { Board } from './board/Board.js';
import { BoardBackdrop } from './board/Brand.js';
import { brandVars } from './board/brand.js';
import { OfflineBadge } from './board/OfflineBadge.js';
import { SoundMark } from './sound/SoundMark.js';
import { createWebAudio, type WebAudio } from './sound/audio.js';
import { useSiren } from './sound/useSiren.js';
import { AlertFallback, AlertScreen } from './alert/AlertScreen.js';
import { useAlertView } from './alert/view.js';
import { ClosedScreen } from './closed/ClosedScreen.js';
import { PairingScreen } from './pairing/PairingScreen.js';
import { isAndroidApp } from './config.js';
import { FullscreenControl } from './shell/Fullscreen.js';
import { RenderGuard } from './shell/RenderGuard.js';
import { reportAlert, reportNightReload } from './sw/quiet.js';
import { createApi } from './session/api.js';
import {
  createPlayerSession,
  type PlayerSession,
  type SessionSnapshot,
} from './session/session.js';
import { createTokenStore } from './session/storage.js';
import { I18nProvider, i18nOf, useI18n } from './i18n.js';
import { rotationOf, useRotation } from './rotation.js';
import { QueueUnavailableBadge } from './queue/QueueUnavailableBadge.js';
import { queueUnavailable } from './queue/view.js';

// A sector board (product `education`, `sport`, `culture`, `transport`) is its own chunk (ADR 0051, 0052, 0053, 0054): a clinic never loads it. A
// failed download (the network is down on the first load) is tried again with a growing pause.
const BOARD_RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;
interface SectorProps {
  state: SessionSnapshot['state'] & object;
  now: () => Date;
  pagerSlot: HTMLElement | null;
}
function SectorBoardLoader({
  load,
  ...props
}: SectorProps & { load: () => Promise<{ default: ComponentType<SectorProps> }> }) {
  const { t } = useI18n();
  const [Loaded, setLoaded] = useState<ComponentType<SectorProps> | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    load().then(
      (m) => alive && setLoaded(() => m.default),
      () => {
        const wait = BOARD_RETRY_MS[Math.min(attempt, BOARD_RETRY_MS.length - 1)]!;
        if (alive) timer = setTimeout(() => setAttempt((n) => n + 1), wait);
      },
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [attempt, load]);
  return Loaded ? (
    <Loaded {...props} />
  ) : (
    <p className="boot" role="status">
      {t('loading')}
    </p>
  );
}
// Literal dynamic imports: the bundler makes one chunk of each board.
const loadEduBoard = () => import('./education/EduBoard.js');
const loadSportBoard = () => import('./sport/SportBoard.js');
const loadCultureBoard = () => import('./culture/CultureBoard.js');
const loadTransportBoard = () => import('./transport/TransportBoard.js');

export function App({
  session: injected,
  makeAudio = createWebAudio,
  recover,
}: {
  session?: PlayerSession;
  /** Test seam: the sound card (default: the browser's AudioContext). */
  makeAudio?: () => WebAudio | null;
  /** Test seam: what to do after a render error (default: reload with a backoff and a loop guard). */
  recover?: () => () => void;
}) {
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
  // answer (`snap.clock`, outside the state so a clock reading never rebuilds the schedule). No
  // clock yet (cold start from the cache, no answer so far) = offset 0: the `serverTime` inside a
  // state is old for a cached one and is never used (ADR 0012 amendment 48/56).
  const offset = snap.clock?.offsetMs ?? 0;
  // `offlineSince` is a device-clock moment: shown in server (corrected) time.
  const badgeSince = snap.offlineSince == null ? null : snap.offlineSince + offset;
  const clock = useCallback(() => Date.now() + offset, [offset]);
  // The header clock and the "today" column use the same corrected instant (not the raw device clock).
  const boardNow = useCallback(() => new Date(Date.now() + offset), [offset]);
  const { code, step } = useRotation(rotation, clock);
  // A closed access shows no alert of any kind, the all-clear screen included (ДП-5).
  const closed = snap.state?.closed === true;
  const alertNow = closed ? undefined : snap.state?.alert;
  const alertView = useAlertView(alertNow, clock);
  // Only a live answer: a cached or not-live state never speaks about the queue.
  const liveQueue =
    snap.source === 'network' && !snap.offline && snap.offlineSince == null
      ? snap.state?.queue
      : undefined;
  // The foreign page of the embed block loads only from a fresh answer; a cached state or one older than
  // the offline-badge threshold gets a plain "no connection" stub (a short network blip keeps the page).
  const embedLive = snap.source !== 'cache' && snap.offlineSince == null;
  useEffect(() => reportAlert(alertNow), [alertNow]);
  const nightReload = snap.state?.nightReload;
  useEffect(() => reportNightReload(nightReload), [nightReload]);
  // The siren (6.5) only from a state that came from the network; the mark (8.2) while sound is blocked.
  const { locked } = useSiren(alertNow, snap.source === 'network', makeAudio);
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
  const soundMark =
    snap.phase === 'board' &&
    locked &&
    alertNow?.siren &&
    alertNow.oblast !== null &&
    !isAndroidApp();
  const [pagerSlot, setPagerSlot] = useState<HTMLElement | null>(null);
  // The background and footer of the clinic belong to the schedule only: an alert, the closed screen
  // and the pairing screen never see them (P2.14).
  const brand =
    snap.phase === 'board' && !closed && alertView === 'none'
      ? snap.state?.organization.board
      : undefined;
  const vars = look
    ? ({ ...paletteVars(paletteOf(look.theme)), ...brandVars(brand) } as CSSProperties)
    : undefined;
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
          closed ? (
            <ClosedScreen support={snap.state.support} />
          ) : alertView !== 'none' && alertNow ? (
            // The warning replaces the schedule; only the offline note stays (the alert may be a
            // cached one, and the staff must know the board is not live).
            <RenderGuard
              key="alert"
              recover={recover}
              fallback={<AlertFallback view={alertView} level={alertNow.level} />}
            >
              <AlertScreen
                view={alertView}
                alert={alertNow}
                floor={snap.state.floor}
                shelters={snap.state.shelters}
              />
            </RenderGuard>
          ) : (
            <>
              {brand?.bgUrl ? <BoardBackdrop url={brand.bgUrl} dim={brand.dim ?? 85} /> : null}
              <RenderGuard key="board" recover={recover}>
                {snap.state.edu !== undefined ? (
                  <SectorBoardLoader
                    load={loadEduBoard}
                    state={snap.state}
                    now={boardNow}
                    pagerSlot={pagerSlot}
                  />
                ) : snap.state.sport !== undefined ? (
                  <SectorBoardLoader
                    load={loadSportBoard}
                    state={snap.state}
                    now={boardNow}
                    pagerSlot={pagerSlot}
                  />
                ) : snap.state.culture !== undefined ? (
                  <SectorBoardLoader
                    load={loadCultureBoard}
                    state={snap.state}
                    now={boardNow}
                    pagerSlot={pagerSlot}
                  />
                ) : snap.state.transport !== undefined ? (
                  <SectorBoardLoader
                    load={loadTransportBoard}
                    state={snap.state}
                    now={boardNow}
                    pagerSlot={pagerSlot}
                  />
                ) : (
                  <Board
                    state={snap.state}
                    now={boardNow}
                    pagerSlot={pagerSlot}
                    // Only a live answer: a cached or not-live state never shows calls (stale).
                    queue={liveQueue}
                    embedLive={embedLive}
                  />
                )}
              </RenderGuard>
            </>
          )
        ) : snap.phase === 'board' ? (
          <p className="boot" role="status">
            {i18n.t('loading')}
          </p>
        ) : (
          <PairingScreen code={snap.code} offline={snap.offline} />
        )}
        {/* One row for everything at the bottom, so nothing can cover anything else. It sits above
            the alert screen: the offline note stays there (the alert may be a cached one). */}
        <div className="strip">
          {snap.phase === 'board' && snap.state ? <OfflineBadge since={badgeSince} /> : null}
          {snap.phase === 'board' &&
          snap.state &&
          !closed &&
          alertView === 'none' &&
          queueUnavailable(liveQueue) ? (
            <QueueUnavailableBadge label={i18n.t('queueUnavailable')} />
          ) : null}
          <div className="strip-pager" ref={setPagerSlot} />
          {soundMark ? <SoundMark /> : null}
          <FullscreenControl compact={!!soundMark} />
        </div>
      </div>
    </I18nProvider>
  );
}
