// The built page of the widget (`widget.html`, its own Vite build of apps/player). Node only puts the
// headers on it; the hashed assets and /widget.js are static files of nginx. Looked up upwards from
// this module: a release has `www/widget.html`, a working copy `apps/player/dist-widget/widget.html`.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CANDIDATES = [
  join('www', 'widget.html'),
  join('apps', 'player', 'dist-widget', 'widget.html'),
];

export function readWidgetShell(from = dirname(fileURLToPath(import.meta.url))): string | null {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    for (const candidate of CANDIDATES) {
      const file = join(dir, candidate);
      if (existsSync(file)) return readFileSync(file, 'utf8');
    }
    dir = dirname(dir);
  }
  return null;
}
