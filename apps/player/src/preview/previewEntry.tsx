import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PreviewParams } from './params.js';
import { PreviewApp } from './PreviewApp.js';

/** Mounts the preview. Nothing else of the player is started: this is the whole entry of a preview page. */
export function startPreview(root: HTMLElement, params: PreviewParams): void {
  createRoot(root).render(
    <StrictMode>
      <PreviewApp params={params} />
    </StrictMode>,
  );
}
