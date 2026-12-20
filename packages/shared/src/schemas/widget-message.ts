// What the loader and the widget page share (ADR 0040 sections 3-4). NO imports: this file is bundled
// into /widget.js, which runs on the clinic's own site and must stay tiny.

/** `wk_` + 22 base64url characters (128 bits). Not a credential: it only reads the public slice. */
export const WIDGET_KEY_RE = /^wk_[A-Za-z0-9_-]{22}$/;

/** Bounds of the frame height the loader accepts, px. */
export const WIDGET_HEIGHT = { min: 120, max: 20000 } as const;

export const WIDGET_HEIGHT_MESSAGE = 'medtablo-widget:height';
export interface WidgetHeightMessage {
  type: typeof WIDGET_HEIGHT_MESSAGE;
  v: 1;
  key: string;
  height: number;
}

/** The only message the loader listens to. */
export function isWidgetHeightMessage(data: unknown, key: string): data is WidgetHeightMessage {
  if (typeof data !== 'object' || data === null) return false;
  const m = data as Record<string, unknown>;
  return (
    m.type === WIDGET_HEIGHT_MESSAGE && m.v === 1 && m.key === key && Number.isInteger(m.height)
  );
}
