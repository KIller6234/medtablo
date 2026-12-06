// Screenshots of the queue strip and badge (task 7.2): `npm run build` first, then
//   node scripts/queue-screenshots.mjs
// Same approach as alert-screenshots.mjs: `vite preview` of apps/player/dist, mocked /api/player/*.
// Writes docs/screenshots/m7-queue-<scene>-<1024|1366|1920>.png (and -3840 for the 4K check).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = `${root}docs/screenshots`;
const PORT = 4180;
const SIZES = [
  [1366, 768],
  [1920, 1080],
  [3840, 2160],
];
// 4K only for these scenes (the repository keeps the screenshots).
const FOUR_K = new Set(['six', 'longcalls']);
const MAP = 'NNNNNNNNNNNNNNNNNNNNNRNNNNN';
const doctor = (i) => ({
  id: `d${i}`,
  floorNumber: 1 + (i % 3),
  spec: [
    'Терапевт',
    'Кардіолог',
    'Невролог',
    'Офтальмолог',
    'Хірург',
    'Педіатр',
    'Гастроентеролог',
  ][i % 7],
  name: ['Щербина Олена Петрівна', 'Згурський Іван Ігорович', 'Калиничев Юрій Юліанович'][i % 3],
  cabinet: i === 1 ? 'Каб. 12А' : String(201 + i),
  hours: ['08:00–14:00', '10:00–16:00', '', '08:00–12:00', '14:00–18:00'],
  note: '',
  isOff: false,
});
const q = (calls, ok = true) => ({ ok, updatedAt: new Date().toISOString(), calls });
const call = (i, cabinet) => ({ ticket: `A-${40 + i}`, cabinet: cabinet ?? String(201 + i) });
const base = ({
  theme = 'blue',
  largeText = false,
  floor = 2,
  queue,
  langs = ['uk'],
  side = true,
}) => ({
  serverTime: new Date().toISOString(),
  organization: { name: 'Міська лікарня № 1', subtitle: 'Поліклініка', logoUrl: null },
  floor: floor === null ? null : { number: floor, name: '', shelter: 'вул. Лікарняна, 1' },
  look: { theme, largeText },
  doctors: Array.from({ length: 9 }, (_, i) => doctor(i)),
  languages: [
    { code: 'uk', name: 'Українська', strings: {} },
    { code: 'en', name: 'English', strings: {} },
  ],
  langRotation: { langs, seconds: 10 },
  alert: side
    ? {
        level: 'none',
        since: null,
        source: 'api',
        data: true,
        oblast: 21,
        map: MAP,
        clearedAt: null,
        siren: true,
      }
    : undefined,
  ...(queue ? { queue } : {}),
});
const scenes = {
  one: () => base({ queue: q([call(2)]) }),
  badge: () => base({ queue: q([call(1, '12A')]) }),
  longcalls: () =>
    base({
      queue: q(
        [0, 1, 2, 3, 4, 5].map((i) => ({
          ticket: `TICKET-${i}-ABCDEFGHI`.slice(0, 20),
          cabinet: `Кабінет ${201 + i} корпус Б`,
        })),
      ),
    }),
  six: () => base({ queue: q([0, 1, 2, 3, 4, 5].map((i) => call(i))) }),
  overflow: () => base({ queue: q(Array.from({ length: 9 }, (_, i) => call(i))) }),
  allfloors: () => base({ floor: null, queue: q([call(1), call(4), call(6)]) }),
  dark: () => base({ theme: 'contrast', queue: q([call(2), call(3)]) }),
  green: () => base({ theme: 'green', largeText: true, queue: q([call(2), call(3)]) }),
  en: () => base({ langs: ['en'], queue: q([call(2), call(3)]) }),
  nomap: () => base({ side: false, queue: q([call(2), call(3), call(5)]) }),
  down: () => base({ queue: q([call(2)], false) }),
};

const server = spawn(
  'npx',
  ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'],
  {
    cwd: `${root}apps/player`,
    stdio: 'ignore',
  },
);
process.on('exit', () => server.kill());
try {
  mkdirSync(out, { recursive: true });
  for (let i = 0; i < 50; i++) {
    if (
      await fetch(`http://localhost:${PORT}/`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const browser = await chromium.launch();
  for (const [name, make] of Object.entries(scenes)) {
    for (const [w, h] of SIZES) {
      if (w === 3840 && !FOUR_K.has(name)) continue;
      const ctx = await browser.newContext({
        viewport: { width: w, height: h },
        serviceWorkers: 'block',
      });
      await ctx.addInitScript(() =>
        globalThis.localStorage.setItem('medtablo.screenToken', 'shot-token'),
      );
      await ctx.route('**/api/player/**', (route) => {
        const url = route.request().url();
        const json = (b) =>
          route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
        if (url.includes('/state')) return json(make());
        if (url.includes('/heartbeat')) return json({ serverTime: new Date().toISOString() });
        return json({ status: 'paired', screen: { id: 's', name: 'Екран', floorId: null } });
      });
      const page = await ctx.newPage();
      await page.goto(`http://localhost:${PORT}/`);
      await page.waitForSelector('.sched');
      await page.waitForTimeout(3000); // the "new call" ring (2.4 s) has faded
      // nothing of the strip may be clipped or leave the stage
      const bad = await page.evaluate(() => {
        const d = globalThis.document;
        const stage = d.querySelector('.stage').getBoundingClientRect();
        return [...d.querySelectorAll('.qstrip, .qchip')]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return (
              e.scrollWidth > e.clientWidth + 1 ||
              r.right > stage.right + 1 ||
              r.bottom > stage.bottom + 1
            );
          })
          .map((e) => e.className);
      });
      if (bad.length) throw new Error(`clipped in ${name}@${w}: ${bad.join(', ')}`);
      await page.screenshot({ path: `${out}/m7-queue-${name}-${w}.png` });
      await ctx.close();
    }
  }
  await browser.close();
  console.log(`screenshots in ${out}`);
} finally {
  server.kill();
}
