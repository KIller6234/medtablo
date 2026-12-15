// R1.4e / R1.4f: every SPA imports `./zod-config.js` FIRST in main.tsx. Zod decides whether it may use
// `new Function` when a schema is built, and a strict CSP reports that probe, so the config must run
// before any module that builds a schema.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

describe('zod-config', () => {
  for (const app of ['admin', 'player', 'superadmin']) {
    it(`${app}: main.tsx imports ./zod-config.js before anything else`, () => {
      const first = /^\s*import\b[^\n]*$/m.exec(read(`${app}/src/main.tsx`))?.[0];
      expect(first).toBe("import './zod-config.js';");
    });
    it(`${app}: zod-config.ts sets jitless and names the tasks`, () => {
      const t = read(`${app}/src/zod-config.ts`);
      expect(t).toContain('z.config({ jitless: true });');
      expect(t).toContain('R1.4f');
    });
  }
});
