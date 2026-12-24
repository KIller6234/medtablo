import type { PreviewTemplate, ThemeId } from '@medtablo/shared';

/**
 * The address of the template preview of the board (ADR 0055). The board is the player at `/`; in development it
 * runs on its own port, so `VITE_PLAYER_ORIGIN` names it (ignored in a production build: the same origin).
 */
export function previewUrl(
  template: PreviewTemplate,
  theme: ThemeId,
  lang: 'uk' | 'en' | null,
): string {
  // Development only: a production build never carries it (the board is on the same origin there).
  const origin = import.meta.env.PROD
    ? ''
    : ((import.meta.env.VITE_PLAYER_ORIGIN as string | undefined) ?? '');
  const q = new URLSearchParams({ preview: template, theme });
  if (lang) q.set('lang', lang);
  return `${origin}/?${q.toString()}`;
}
