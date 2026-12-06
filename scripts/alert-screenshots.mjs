// Screenshots of the alert screens and the side map (tasks 6.3/6.4): `npm run build` first, then
//   node scripts/alert-screenshots.mjs
// Serves apps/player/dist with `vite preview`, mocks /api/player/* in the browser (no server, no
// database) and writes docs/screenshots/m6-alert-<scene>-<width>.png at 1024, 1366 and 1920.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.env.SHOT_OUT ?? `${root}docs/screenshots`;
const PORT = 4179;
const MAP = 'NNNNNNNNNNNNNNNNNNNNNRNNNNN'.replace(/^(.{3})./, '$1Y').replace(/^(.{13})./, '$1P');
// SHOT_SIZES="3840x2160" SHOT_OUT=<dir> node scripts/alert-screenshots.mjs: a one-off check at another size.
const SIZES = process.env.SHOT_SIZES
  ? process.env.SHOT_SIZES.split(',').map((s) => s.split('x').map(Number))
  : [
      [1024, 576],
      [1366, 768],
      [1920, 1080],
    ];
const doctor = (i) => ({
  id: `d${i}`,
  floorNumber: 2,
  spec: ['Терапевт', 'Кардіолог', 'Невролог', 'Офтальмолог', 'Хірург', 'Педіатр'][i % 6],
  name: ['Щербина Олена Петрівна', 'Згурський Іван Ігорович', 'Калиничев Юрій Юліанович'][i % 3],
  cabinet: String(201 + i),
  hours: ['08:00–14:00', '10:00–16:00', '', '08:00–12:00', '14:00–18:00'],
  note: '',
  isOff: false,
});
const base = (alert, rotation = ['uk']) => ({
  serverTime: new Date().toISOString(),
  organization: { name: 'Міська лікарня № 1', subtitle: 'Поліклініка', logoUrl: null },
  floor: {
    number: 2,
    name: '',
    shelter: 'вул. Лікарняна, 1\nпідвал, вхід з двору (праворуч від головного входу)',
    tr: { en: { shelter: 'Likarniana St, 1\nbasement, yard entrance (right of the main door)' } },
  },
  look: { theme: 'blue', largeText: false },
  doctors: Array.from({ length: 7 }, (_, i) => doctor(i)),
  languages: [
    { code: 'uk', name: 'Українська', strings: {} },
    { code: 'en', name: 'English', strings: {} },
  ],
  langRotation: { langs: rotation, seconds: 10 },
  alert,
});
const ago = (s) => new Date(Date.now() - s * 1000).toISOString();
const A = (over) => ({
  level: 'none',
  since: null,
  source: 'api',
  data: true,
  oblast: 21,
  map: MAP,
  clearedAt: null,
  siren: true,
  ...over,
});
const scenes = {
  schedule: () => base(A({})),
  red: () => base(A({ level: 'red', since: ago(300) })),
  yellow: () => base(A({ level: 'yellow', since: ago(300) })),
  test: () => base(A({ level: 'red', source: 'test', since: ago(30) })),
  clear: () => base(A({ clearedAt: ago(5) })),
  nodata: () => base(A({ level: 'yellow', data: false, map: null, since: ago(300) })),
  long: () => {
    const st = base(A({ level: 'red', since: ago(300) }), ['de']);
    st.languages.push({
      code: 'de',
      name: 'Deutsch',
      strings: {
        alarmTitle: 'ACHTUNG! LUFTALARM WURDE AUSGERUFEN',
        red: 'ROTE GEFAHRENSTUFE',
        go: 'BITTE BEGEBEN SIE SICH ZUM NÄCHSTEN SCHUTZRAUM',
        shelter: 'Nächster Schutzraum:',
      },
    });
    st.floor.shelter = Array(5)
      .fill(
        'вул. Лікарняна, 1, підвал, вхід з двору праворуч від головного входу, не користуйтеся ліфтом',
      )
      .join('\n');
    return st;
  },
  longde: () => {
    const st = scenes.long();
    st.floor.shelter = Array(6)
      .fill(
        'вул. Лікарняна, 1, підвал, вхід з двору праворуч від головного входу, не користуйтеся ліфтом, дотримуйтесь вказівок персоналу',
      )
      .join('\n');
    return st;
  },
  en: () => base(A({ level: 'red', since: ago(300) }), ['en']),
};

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
  cwd: `${root}apps/player`,
  stdio: 'ignore',
});
const stop = () => server.kill();
process.on('exit', stop);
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
      await page.waitForSelector(name === 'schedule' ? '.bside' : '.alert-screen');
      await page.waitForTimeout(700);
      // The bottom pills (offline, sound, fullscreen) and the page counter never overlap each other
      // or the content of the screen.
      const overlap = await page.evaluate(() => {
        const d = globalThis.document;
        const pills = [...d.querySelectorAll('.pager, .offline-badge, .sound-mark, .fs-ctl')].map(
          (e) => [e.className, e.getBoundingClientRect()],
        );
        const content = [
          ...d.querySelectorAll(
            '.alert-head, .alert-shelterbox, .sched:not(.measure), .bside .amap, .alert-map',
          ),
        ].map((e) => [e.className, e.getBoundingClientRect()]);
        const hit = (x, y) =>
          x.left < y.right - 1 &&
          y.left < x.right - 1 &&
          x.top < y.bottom - 1 &&
          y.top < x.bottom - 1;
        const bad = [];
        pills.forEach(([a, x], i) => {
          pills.slice(i + 1).forEach(([b, y]) => hit(x, y) && bad.push(`${a} / ${b}`));
          content.forEach(([b, y]) => hit(x, y) && bad.push(`${a} / ${b}`));
        });
        return bad;
      });
      if (overlap.length) throw new Error(`overlap in ${name}@${w}: ${overlap.join(', ')}`);
      if (name !== 'schedule') {
        // nothing of the warning may be clipped: the screen, the headline and the address box all fit
        const bad = await page.evaluate(() =>
          [...globalThis.document.querySelectorAll('.alert-screen, .alert-head, .alert-shelterbox')]
            .filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1)
            .map((e) => e.className)
            .concat(
              (() => {
                const box = globalThis.document
                  .querySelector('.alert-shelterbox')
                  ?.getBoundingClientRect();
                const last = globalThis.document
                  .querySelector('.alert-address')
                  ?.getBoundingClientRect();
                const first = globalThis.document
                  .querySelector('.alert-shelter-label')
                  ?.getBoundingClientRect();
                return box &&
                  last &&
                  first &&
                  (first.top < box.top - 1 || last.bottom > box.bottom + 1)
                  ? ['address cut']
                  : [];
              })(),
            ),
        );
        if (bad.length) throw new Error(`clipped in ${name}@${w}: ${bad.join(', ')}`);
      }
      await page.screenshot({ path: `${out}/m6-alert-${name}-${w}.png` });
      await ctx.close();
    }
  }
  await browser.close();
  console.log(`screenshots in ${out}`);
} finally {
  stop();
}
