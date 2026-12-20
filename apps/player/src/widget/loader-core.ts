// The logic of /widget.js (ADR 0040 sections 2-3). It runs with the full rights of the clinic's page,
// so it is tiny, has no dependencies, evaluates nothing and talks only to the origin it came from.
import {
  isWidgetHeightMessage,
  WIDGET_HEIGHT,
  WIDGET_KEY_RE,
} from '@medtablo/shared/src/schemas/widget-message.js';
// Named imports: only the frame's title gets into widget.js.
import { widgetTitle as enTitle } from '@medtablo/shared/locales/en/board.json';
import { widgetTitle as ukTitle } from '@medtablo/shared/locales/uk/board.json';

export function mountWidget(script: HTMLScriptElement, win: Window): HTMLIFrameElement | null {
  const { key = '', zone = 'all', lang = 'uk', theme = 'light' } = script.dataset;
  if (!WIDGET_KEY_RE.test(key)) return null;
  const origin = new URL(script.src).origin;
  const doc = script.ownerDocument;

  const frame = doc.createElement('iframe');
  const query = new URLSearchParams({ zone, lang, theme });
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('loading', 'lazy');
  frame.title = lang === 'en' ? enTitle : ukTitle;
  frame.style.cssText = 'display:block;border:0;width:100%;height:600px';
  frame.src = `${origin}/widget/${key}?${query.toString()}`;

  win.addEventListener('message', (e) => {
    if (e.origin !== origin || e.source !== frame.contentWindow) return;
    if (!isWidgetHeightMessage(e.data, key)) return;
    const height = Math.min(WIDGET_HEIGHT.max, Math.max(WIDGET_HEIGHT.min, e.data.height));
    frame.style.height = `${height}px`;
  });

  if (script.parentNode === doc.head) {
    if (doc.body) doc.body.appendChild(frame);
    else doc.addEventListener('DOMContentLoaded', () => doc.body.appendChild(frame));
  } else {
    script.after(frame);
  }
  return frame;
}
