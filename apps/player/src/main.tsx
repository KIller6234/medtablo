import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';
import { App } from './App.js';
import './styles.css';
import { browserNightlyDeps, scheduleNightlyReload } from './sw/nightly.js';
import { isQuiet } from './sw/quiet.js';
import { browserRegisterEnv, registerServiceWorker } from './sw/register.js';

// Avoid zod's `new Function` probe, which a strict CSP reports as a violation.
z.config({ jitless: true });

const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

// Production only (the dev server serves modules, a worker would cache them). Both are optional extras:
// the board works the same without a service worker, and the nightly reload also picks up a new build there.
if (import.meta.env.PROD) {
  void registerServiceWorker(browserRegisterEnv());
  scheduleNightlyReload(browserNightlyDeps(() => isQuiet()));
}
