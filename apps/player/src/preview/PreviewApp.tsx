// The template preview of the cabinet (ADR 0055): the very components of a real screen, drawn from a state of demo
// data. It is not a screen: no token, no socket, no heartbeat, no service worker, no cache; the only input is the
// address. A lazy chunk of the player (the demo data never gets into the main entry).
import {
  buildPreviewState,
  paletteOf,
  paletteVars,
  PREVIEW_TEXT,
  type PlayerState,
} from '@medtablo/shared';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Board } from '../board/Board.js';
import {
  SectorBoardLoader,
  loadCultureBoard,
  loadEduBoard,
  loadSportBoard,
  loadTransportBoard,
} from '../board/SectorBoardLoader.js';
import { I18nProvider, i18nOf } from '../i18n.js';
import { rotationOf, useRotation } from '../rotation.js';
import { RenderGuard } from '../shell/RenderGuard.js';
import { previewTitle, type PreviewParams } from './params.js';
import './preview.css';

const noRecovery = () => () => undefined;
const clock = () => new Date();
const deviceMs = () => Date.now();

const LOADERS = {
  education: loadEduBoard,
  sport: loadSportBoard,
  culture: loadCultureBoard,
  transport: loadTransportBoard,
} as const;

export function PreviewApp({ params }: { params: PreviewParams }) {
  const state = useMemo<PlayerState>(() => {
    const built = buildPreviewState(params.template, Date.now());
    return {
      ...built,
      look: { ...built.look, theme: params.theme },
      ...(params.lang
        ? { langRotation: { langs: [params.lang], seconds: built.langRotation.seconds } }
        : {}),
    };
  }, [params]);
  const { code, step } = useRotation(rotationOf(state), deviceMs);
  const i18n = useMemo(() => i18nOf(state, code), [state, code]);
  const [pagerSlot, setPagerSlot] = useState<HTMLElement | null>(null);
  const bannerLang = i18n.code === 'en' ? 'en' : 'uk';
  const banner = PREVIEW_TEXT[bannerLang];
  useEffect(() => {
    document.documentElement.lang = i18n.code;
  }, [i18n.code]);
  useEffect(() => {
    document.title = previewTitle(params.template);
  }, [params.template]);
  const rotating = rotationOf(state).langs.length > 1;
  const vars = paletteVars(paletteOf(state.look.theme)) as CSSProperties;
  const loader = params.template === 'medical' ? null : LOADERS[params.template];
  return (
    <I18nProvider value={i18n}>
      <div
        className="stage"
        style={vars}
        data-theme={state.look.theme}
        lang={i18n.code}
        data-phase={rotating ? step % 2 : undefined}
      >
        <div className="strip">
          <p className="preview-banner" lang={bannerLang}>
            {banner}
          </p>
          <div className="strip-pager" ref={setPagerSlot} />
        </div>
        <RenderGuard key="board" recover={noRecovery}>
          {loader ? (
            <SectorBoardLoader load={loader} state={state} now={clock} pagerSlot={pagerSlot} />
          ) : (
            <Board state={state} now={clock} pagerSlot={pagerSlot} />
          )}
        </RenderGuard>
      </div>
    </I18nProvider>
  );
}
