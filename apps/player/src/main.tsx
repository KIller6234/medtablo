import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';
import { App } from './App.js';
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

// Avoid zod's `new Function` probe, which a strict CSP reports as a violation.
z.config({ jitless: true });

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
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
