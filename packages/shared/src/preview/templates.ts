// The five board templates of a screen, kept apart from the demo data so that code which only needs the names (the
// address of a preview, the cabinet) never pulls the demo rows with it (ADR 0055).
export const PREVIEW_TEMPLATES = ['medical', 'education', 'sport', 'culture', 'transport'] as const;
export type PreviewTemplate = (typeof PREVIEW_TEMPLATES)[number];

export const isPreviewTemplate = (v: unknown): v is PreviewTemplate =>
  typeof v === 'string' && (PREVIEW_TEMPLATES as readonly string[]).includes(v);
