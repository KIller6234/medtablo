import './zod-config.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { PREVIEW_LOAD_ERROR } from '@medtablo/shared';
import { parsePreview, previewTitle } from './preview/params.js';
import './styles.css';
import { RenderGuard } from './shell/RenderGuard.js';
import { scheduleRecovery } from './shell/recover.js';
import { pageGuard } from './shell/reloadGuard.js';
import { startWatchdog } from './shell/watchdog.js';
import { keepAwake } from './shell/wakeLock.js';
import { browserNightlyDeps, scheduleNightlyReload } from './sw/nightly.js';
import { isNightReloadOn, isQuiet } from './sw/quiet.js';
import { tokenTag } from './offline/store.js';
import { createTokenStore } from './session/storage.js';
import { browserRegisterEnv, registerServiceWorker } from './sw/register.js';

const root = document.getElementById('root');
// The template preview of the cabinet (ADR 0055) is decided first and runs alone: no token, socket, heartbeat,
// service worker, cache or watchdog. Its code and demo data are a lazy chunk.
const preview = parsePreview(window.location.search);
if (root && preview) {
  // The tab says what it is before the chunk arrives (and when it does not).
  document.title = previewTitle(preview.template);
  import('./preview/previewEntry.js').then(
    (m) => m.startPreview(root, preview),
    () => {
      root.textContent = PREVIEW_LOAD_ERROR;
    },
  );
} else {
  startShell(root);
}

function startShell(host: HTMLElement | null) {
  if (host)
    createRoot(host).render(
      <StrictMode>
        <RenderGuard>
          <App />
        </RenderGuard>
      </StrictMode>,
    );

  // Production only (the dev server serves modules, a worker would cache them). Both are optional extras:
  // the board works the same without a service worker, and the nightly reload also picks up a new build there.
  if (import.meta.env.PROD) {
    void registerServiceWorker(browserRegisterEnv());
    scheduleNightlyReload(
      browserNightlyDeps(
        () => isQuiet(),
        isNightReloadOn,
        tokenTag(createTokenStore().get() ?? 'unpaired'),
      ),
    );
  }

  // Self-healing (8.3): a frozen page is reloaded (at most 3 times in 10 minutes, see reloadGuard);
  // the screen stays on where the browser allows it.
  let recovering = false;
  startWatchdog(() => {
    if (recovering) return;
    recovering = true; // the page reloads (or retries every 5 minutes inside scheduleRecovery)
    scheduleRecovery({ guard: pageGuard, reload: () => window.location.reload() });
  });
  keepAwake(navigator, document);
}
