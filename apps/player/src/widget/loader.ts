// Entry of /widget.js (built as one classic script by vite.widget.config.ts).
import { mountWidget } from './loader-core.js';

const script = document.currentScript;
if (script instanceof HTMLScriptElement) mountWidget(script, window);
