import { useEffect, useState, type ComponentType } from 'react';
import type { PlayerState } from '@medtablo/shared';
import { useI18n } from '../i18n.js';

// A sector board (product `education`, `sport`, `culture`, `transport`) is its own chunk (ADR 0051, 0052, 0053, 0054): a clinic never loads it. A
// failed download (the network is down on the first load) is tried again with a growing pause.
const BOARD_RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;
export interface SectorProps {
  state: PlayerState;
  now: () => Date;
  pagerSlot: HTMLElement | null;
}
export function SectorBoardLoader({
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
export const loadEduBoard = () => import('../education/EduBoard.js');
export const loadSportBoard = () => import('../sport/SportBoard.js');
export const loadCultureBoard = () => import('../culture/CultureBoard.js');
export const loadTransportBoard = () => import('../transport/TransportBoard.js');
