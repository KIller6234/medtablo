import {
  clampEmbedSize,
  parseEmbedUrl,
  playerEmbedContext,
  toUnicodeHost,
  type PlayerEmbed,
} from '@medtablo/shared';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useI18n } from '../i18n.js';
import { ensureFrameSrcPolicy } from './embed-csp.js';

/** No `load` event in this time: the page is slow or gone, the neutral stub is shown. */
export const EMBED_LOAD_TIMEOUT_MS = 20_000;
/** After that the stub gives way to a new attempt (a site that was down is back without a visit). */
export const EMBED_RETRY_MS = 5 * 60_000;
/** The foreign page is laid out as on a 1920 px wide screen and scaled to the real board width. */
export const EMBED_LOGICAL_WIDTH = 1920;

/**
 * The block with a foreign page (ADR 0029). The board CSP allows `frame-src https:` on purpose, so this
 * component is the second line behind the server: the address must pass the SAME rules again (https,
 * no port or credentials, no IP, not ours, on the allowlist) before any element with a foreign `src`
 * exists, and a `frame-src` policy with exactly the allowlist is put on the document first (redirects
 * inside the frame cannot leave it). `Board` is not mounted during an alert, the all-clear and a closed
 * access, so the frame is gone from the document then; `live` is false for a cached or stale state (the
 * browser's own error page would show), which gets a plain stub.
 */
export function EmbedBlock({
  embed,
  live,
  own,
}: {
  embed: PlayerEmbed;
  /** The state is fresh from the network. */
  live: boolean;
  /** Test seam: hostnames that must never be framed (default: this very page plus the server's list). */
  own?: readonly string[];
}) {
  const { t } = useI18n();
  const ownKey = own?.join('\n') ?? '';
  const ownDomainsKey = embed.ownDomains?.join('\n') ?? '';
  const allowKey = embed.allow.join('\n');
  const verdict = useMemo(() => {
    const ctx = playerEmbedContext(embed.ownDomains, window.location.hostname);
    return parseEmbedUrl(embed.url, {
      allow: embed.allow,
      own: own ? [...own, ...ctx.own] : ctx.own,
      rules: ctx.rules,
    });
    // `own`, `allow` and `ownDomains` are compared by content: a new array with the same entries is the same rule.
  }, [embed.url, allowKey, ownKey, ownDomainsKey]);
  const stageRef = useRef<HTMLElement>(null);
  const scale = useStageScale(stageRef);
  const box = (child: React.ReactNode, title: string) => (
    <aside
      ref={stageRef}
      className={`bembed bembed-${embed.placement}`}
      style={sizeStyle(embed, scale)}
      data-embed-state={embed.probe?.state}
      aria-label={title}
    >
      {child}
    </aside>
  );
  if (!verdict.ok) return box(<Stub text={t('embedUnavailable')} />, t('embedUnavailable'));
  const title = t('embedTitle', { host: toUnicodeHost(verdict.host) });
  // Only a definite answer hides the page. `unreachable` (one timeout or 5xx while saving) and
  // `inconclusive` (our request was refused) must not hide a page the board may well open.
  const refused = embed.probe?.state === 'blocked' || embed.probe?.state === 'redirect_off_list';
  if (!live) return box(<Stub text={t('embedOffline')} />, title);
  if (refused) {
    return box(<Stub text={t('embedBlocked', { host: toUnicodeHost(verdict.host) })} />, title);
  }
  return box(
    <Frame key={verdict.url} url={verdict.url} host={verdict.host} allow={embed.allow} />,
    title,
  );
}

const sizeStyle = (e: PlayerEmbed, scale: number): CSSProperties & { '--embed-scale': number } => ({
  // A stored size outside the range of its place is brought to the nearest bound, never trusted.
  ...(e.placement === 'right'
    ? { width: `${clampEmbedSize('right', e.sizePct)}%` }
    : { height: `${clampEmbedSize('bottom', e.sizePct)}%` }),
  '--embed-scale': scale,
});

/** Width of the board in 1920 px units. 1 where there is no layout engine (tests). */
function useStageScale(ref: React.RefObject<HTMLElement | null>): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const board = ref.current?.closest('.board');
    if (!board || typeof ResizeObserver === 'undefined') return;
    const read = () => {
      const w = board.getBoundingClientRect().width;
      if (w > 0) setScale(Math.round((w / EMBED_LOGICAL_WIDTH) * 1000) / 1000);
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(board);
    return () => ro.disconnect();
  }, [ref]);
  return scale;
}

function Stub({ text }: { text: string }) {
  return (
    <div className="bembed-box">
      <p className="bembed-stub" role="status">
        {text}
      </p>
    </div>
  );
}

/** The one place where the foreign element is made: fixed attributes, the policy first, one timer. */
function Frame({ url, host, allow }: { url: string; host: string; allow: readonly string[] }) {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<'policy' | 'loading' | 'loaded' | 'failed'>('policy');
  const allowKey = allow.join('\n');
  // Every change of the list is judged again, also while the page is already shown.
  useEffect(() => {
    const policy = ensureFrameSrcPolicy(allow);
    if (policy === 'ready') {
      setPhase((p) => (p === 'policy' ? 'loading' : p));
      return;
    }
    setPhase('policy');
    if (policy === 'reload') window.location.reload();
  }, [allowKey]);
  useEffect(() => {
    if (phase !== 'loading') return;
    const id = setTimeout(() => setPhase('failed'), EMBED_LOAD_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [phase, attempt]);
  useEffect(() => {
    if (phase !== 'failed') return;
    const id = setTimeout(() => {
      setAttempt((a) => a + 1);
      setPhase('loading');
    }, EMBED_RETRY_MS);
    return () => clearTimeout(id);
  }, [phase]);
  if (phase === 'failed') {
    return <Stub text={t('embedBlocked', { host: toUnicodeHost(host) })} />;
  }
  if (phase === 'policy') return <div className="bembed-box" />;
  return (
    <div className="bembed-box">
      <div className="bembed-scaler">
        <iframe
          key={attempt}
          className="bembed-frame"
          src={url}
          title={t('embedTitle', { host: toUnicodeHost(host) })}
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          allow=""
          loading="eager"
          tabIndex={-1}
          onLoad={() => setPhase('loaded')}
        />
      </div>
    </div>
  );
}
