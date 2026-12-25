// Global accessibility spec (closes S6 of the 2026-12-07 audit, docs/A11Y.md). One self-sufficient file:
//
//  1. BOARD (player): 3 themes x normal / large letters x every screen the board can show (schedule,
//     worst data, all floors with a queue call, yellow and red alert, all-clear, the shelter list of 2+
//     pages, "Доступ завершено", pairing code, moving line, offline badge), axe with every WCAG tag plus
//     best-practice, the 1.56cqw text floor measured in computed px at 1080p, reduced motion.
//     The API is mocked in the browser and the time is frozen (like csp-board.spec.ts): nothing here
//     depends on the database, on the clock or on a real alert service.
//  2. SUPERADMIN at 1280 and 375: every section, every dialog, error states, the drawer, focus
//     after Esc, no sideways scroll at 375 and 320.
//  3. CABINET: sign-in (+ error), every tab, the branch switcher, the access banners (suspended,
//     closed, not started) and the three states of the e-mail confirmation page.
//
// Findings are never "fixed" here: a known and tracked defect is a `test.fixme` with its task number.
//
// Run: LD_LIBRARY_PATH=$HOME/pwlibs/root/usr/lib/x86_64-linux-gnu npx playwright test --project=chromium e2e/a11y.spec.ts
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { createPrisma } from '../apps/server/src/db.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { adminApi, pairingCode, type AdminApi } from './support/admin-api.js';
import { loginGate } from './support/login-gate.js';
import { createStaff, STAFF_PASSWORD } from './support/platform-session.js';
import { stepUpViaApi } from './support/step-up.js';
import {
  createSecondOrg,
  ORG2_LOGIN,
  ORG2_PASSWORD,
  type SecondOrg,
} from './support/second-org.js';
import { PLATFORM_KEY_SECRET } from './support/stack.js';

// Manually created contexts + `retain-on-failure` traces raced on the artifacts folder once.
test.use({ trace: 'off' });

const root = path.resolve(import.meta.dirname, '..');
const RUN = Date.now().toString(36);

// ---------------------------------------------------------------------------------------------
// Axe
// ---------------------------------------------------------------------------------------------

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/**
 * Rules waived on purpose, each with the reason. Nothing is switched off wholesale: a rule listed here
 * is dropped only for the exact selector named, everywhere else it still counts.
 */
const WAIVED: { rule: string; selector: string; why: string }[] = [
  {
    rule: 'region',
    selector: '#fs-hint',
    why:
      'The F11 / "На весь екран" hint is a service text for the staff who set the TV up, drawn beside the ' +
      'fullscreen button (docs/A11Y.md 2026-12-07, NIT "#fs-hint is outside a landmark"). Moderate, ' +
      'best-practice only (not a WCAG criterion); reported, not hidden.',
  },
  {
    rule: 'region',
    selector: '.ticker-run',
    why:
      'The moving line (role=marquee, aria-live=off) is not a landmark; the rule is best-practice only and ' +
      'moderate. The board is a kiosk without a screen reader user (docs/A11Y.md, queue strip). Reported in ' +
      'the stage-1 test report as a finding for the ui-designer; the rest of the rules still apply to it.',
  },
  {
    rule: 'region',
    selector: '.ticker-still',
    why: 'The still variant of the moving line under reduced motion: the same reason as .ticker-run.',
  },
];

function waived(rule: string, targets: string[]): boolean {
  return WAIVED.some((w) => w.rule === rule && targets.some((t) => t.includes(w.selector)));
}

/** Axe on the page as it is now; the message names the rule and the first elements. */
async function axeViolations(page: Page, scope?: string): Promise<string[]> {
  const builder = new AxeBuilder({ page }).withTags(TAGS);
  if (scope) builder.include(scope);
  const result = await builder.analyze();
  return result.violations
    .filter((v) => !v.nodes.every((n) => waived(v.id, n.target.map(String))))
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

async function expectClean(page: Page, label: string, scope?: string): Promise<void> {
  expect(await axeViolations(page, scope), `axe: ${label}`).toEqual([]);
}

/** WCAG 1.4.10: the page never scrolls sideways. */
async function expectNoSidewaysScroll(page: Page, label: string): Promise<void> {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over, `${label}: sideways scroll`).toBeLessThanOrEqual(0);
}

// ---------------------------------------------------------------------------------------------
// 1. The board
// ---------------------------------------------------------------------------------------------

const FIXED = '2026-12-15T10:00:00.000Z'; // a Tuesday, midday in Kyiv
const TOKEN = `st_${'b'.repeat(43)}`;
const THEMES = ['blue', 'green', 'contrast'] as const;
const LARGE = [false, true] as const;
/** The text floor of the board: 1.56cqw at a 1920 px wide stage (docs/A11Y.md, "Board text floor"). */
const FLOOR_PX = (1.56 * 1920) / 100;

type Theme = (typeof THEMES)[number];
interface Look {
  theme: Theme;
  large: boolean;
}

const HOURS_FULL = ['08:00–14:00', '08:00–14:00', '', '10:00–16:00', '08:00–12:00'];
const doc = (
  id: number,
  floorNumber: number,
  spec: string,
  name: string,
  cabinet: string,
  extra: { note?: string; hours?: string[]; isOff?: boolean } = {},
) => ({
  id: String(id),
  floorNumber,
  spec,
  name,
  cabinet,
  hours: extra.hours ?? HOURS_FULL,
  note: extra.note ?? '',
  isOff: extra.isOff ?? false,
});

const NORMAL_DOCTORS = [
  doc(1, 1, 'Терапевт', 'Іваненко Іван Іванович', '101', {
    hours: ['за попереднім записом', '08:00–14:00', '', '10:00–16:00', '08:00–12:00'],
  }),
  doc(2, 1, 'Хірург', 'Щербина Олена Петрівна', '102', { note: 'Прийом за записом' }),
  doc(3, 1, 'Окуліст', 'Згурський Юрій Миколайович', '103'),
  doc(4, 2, 'Кардіолог', 'Калиничев Андрій Сергійович', '201'),
  doc(5, 2, 'Невролог', 'Юлія Коваленко', '202', { isOff: true }),
  doc(6, 3, 'Ендокринолог', 'Мельник Тарас Олексійович', '301', { note: 'Лише вівторок' }),
];

const LONG_NAME = 'Христофоровська-Ґжицька Олександра-Вікторія Левківна-Максимівна';
const LONG_SPEC = 'Лікар-невролог-реабілітолог вищої категорії, дитячий та підлітковий напрям';
const LONG_NOTE =
  'Прийом за попереднім записом, приносити направлення та результати попередніх обстежень, вхід з бічного двору';
const WORST_DOCTORS = Array.from({ length: 24 }, (_, i) =>
  doc(100 + i, 1, `${LONG_SPEC} ${i + 1}`, `${LONG_NAME} ${i + 1}`, String(100 + i), {
    note: LONG_NOTE,
    isOff: i % 7 === 3,
    hours: i % 3 === 1 ? ['за попереднім записом', ...HOURS_FULL.slice(1)] : HOURS_FULL,
  }),
);

const LONG_SHELTER =
  'Укриття № 14 (підвальне приміщення лікувального корпусу), вхід з внутрішнього двору ліворуч від головних сходів, далі за зеленими стрілками до ' +
  'залізних дверей із написом «Укриття», другий поверх нижче рівня землі';
const SHELTERS = Array.from({ length: 14 }, (_, i) => ({
  number: i + 1,
  shelter: `${LONG_SHELTER} (поверх ${i + 1})`,
}));

const alertOf = (level: 'yellow' | 'red' | 'none', extra: object = {}) => ({
  level,
  since: FIXED,
  source: 'test',
  data: true,
  oblast: 10,
  map: level === 'red' ? 'NNNNNNNNNNRNNNNNNNNNNPNNNNN' : 'NNNNNNNNNNYNNNNNNNNNNNNNNNN',
  clearedAt: null,
  siren: false,
  sirenSeconds: 10,
  showMap: true,
  ...extra,
});

interface Extra {
  floor?: number | null;
  doctors?: object[];
  alert?: object;
  queue?: object;
  ticker?: object;
  closed?: true;
  edu?: object | null;
  sport?: object | null;
  culture?: object | null;
  transport?: object | null;
  shelters?: object[];
  langs?: string[];
}

function stateOf(look: Look, e: Extra = {}) {
  const floor = e.floor === undefined ? 1 : e.floor;
  const all = e.doctors ?? NORMAL_DOCTORS;
  return {
    serverTime: FIXED,
    organization: {
      name: 'Комунальне некомерційне підприємство «Міська лікарня»',
      subtitle: 'Поліклініка',
      logoUrl: null,
    },
    floor:
      floor === null
        ? null
        : { number: floor, name: 'Перший', shelter: 'Підвал головного корпусу, вхід з двору' },
    look: { theme: look.theme, largeText: look.large },
    doctors:
      floor === null
        ? all
        : all.filter((d) => (d as { floorNumber: number }).floorNumber === floor),
    languages: [
      { code: 'uk', name: 'Українська', strings: {} },
      { code: 'en', name: 'English', strings: {} },
    ],
    langRotation: { langs: e.langs ?? ['uk'], seconds: 15 },
    ...(e.alert ? { alert: e.alert } : {}),
    ...(e.queue ? { queue: e.queue } : {}),
    ...(e.ticker ? { ticker: e.ticker } : {}),
    ...(e.closed ? { closed: true } : {}),
    ...(e.edu !== undefined ? { edu: e.edu } : {}),
    ...(e.sport !== undefined ? { sport: e.sport } : {}),
    ...(e.culture !== undefined ? { culture: e.culture } : {}),
    ...(e.transport !== undefined ? { transport: e.transport } : {}),
    ...(floor === null && e.shelters ? { shelters: e.shelters } : {}),
  };
}

interface Net {
  state: object | null;
  /** `true`: every read of the state fails like a lost link. */
  down: boolean;
  etag: number;
}

async function mockApi(page: Page, net: Net): Promise<void> {
  if (net.state)
    await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    (route) => {
      const url = route.request().url();
      if (net.down) return route.abort('connectionrefused');
      if (url.includes('/player/state') && net.state)
        return route.fulfill({
          json: net.state,
          headers: { etag: `W/"${net.etag}"`, 'cache-control': 'no-store' },
        });
      if (url.includes('pair/request'))
        return route.fulfill({
          json: {
            code: '123456',
            token: TOKEN,
            expiresAt: new Date(Date.parse(FIXED) + 600_000).toISOString(),
            pollSec: 3,
          },
        });
      if (url.includes('pair/status'))
        return route.fulfill({
          json: net.state
            ? { status: 'paired', screen: { id: 's', name: 'x', floorId: null } }
            : {
                status: 'pending',
                code: '123456',
                expiresAt: new Date(Date.parse(FIXED) + 600_000).toISOString(),
              },
        });
      return route.fulfill({ json: { serverTime: FIXED } });
    },
  );
  await page.routeWebSocket('**/ws/player', (ws) => {
    ws.onMessage(() => ws.send(JSON.stringify({ type: 'hello', v: 1, version: 1 })));
  });
}

interface Board {
  page: Page;
  net: Net;
  context: BrowserContext;
}

/** A fresh context (own IndexedDB), a frozen clock, a mocked API, the player at 1920x1080. */
async function openBoard(
  browser: Browser,
  state: object | null,
  ready: string,
  opts: { reducedMotion?: boolean } = {},
): Promise<Board> {
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1920, height: 1080 },
    reducedMotion: opts.reducedMotion ? 'reduce' : 'no-preference',
  });
  const page = await context.newPage();
  const net: Net = { state, down: false, etag: 1 };
  await page.clock.setFixedTime(FIXED);
  await mockApi(page, net);
  await page.goto(process.env.E2E_PLAYER_URL!);
  await expect(page.locator(ready).first()).toBeVisible({ timeout: 20_000 });
  await settle(page);
  return { page, net, context };
}

/** Fonts loaded and the 0.5 s language fade over (axe reads the colours at that moment). */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(900);
}

/** The text floor, measured: computed px of what patients read from 5 m. */
async function expectTextFloor(page: Page, selectors: string[], label: string): Promise<void> {
  const sizes = await page.evaluate((sels) => {
    const out: Record<string, number[]> = {};
    for (const s of sels)
      out[s] = [...document.querySelectorAll(s)]
        .filter((el) => !el.closest('.measure'))
        .map((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    return out;
  }, selectors);
  for (const [sel, list] of Object.entries(sizes)) {
    expect(list.length, `${label}: ${sel} is on the screen`).toBeGreaterThan(0);
    for (const px of list)
      expect(px, `${label}: ${sel} is ${px}px`).toBeGreaterThanOrEqual(FLOOR_PX - 0.05);
  }
}

interface Scenario {
  name: string;
  ready: string;
  state: (look: Look) => object | null;
  /** Elements whose text must keep the floor. */
  floor?: string[];
  /** Extra checks on the open board. */
  extra?: (page: Page, look: Look) => Promise<void>;
}

// The timetable board of the product `education` (ADR 0051). FIXED is Tuesday 12:00 in Kyiv: lesson 4 is going on.
const EDU_LONG_SUBJECT =
  'Інтегрований курс «Захист України» з основами домедичної допомоги та цивільного захисту';
const EDU_BELLS = [
  { n: 1, from: '08:30', to: '09:15' },
  { n: 2, from: '09:25', to: '10:10' },
  { n: 3, from: '10:20', to: '11:05' },
  { n: 4, from: '11:30', to: '12:15' },
  { n: 5, from: '12:30', to: '13:15' },
  { n: 6, from: '13:25', to: '14:10' },
];
const eduLessons = (group: number) =>
  EDU_BELLS.map((b, i) => ({
    g: group,
    d: 2,
    n: b.n,
    s:
      i === 3 ? EDU_LONG_SUBJECT : ['Математика', 'Фізика', 'Хімія', 'Історія', 'Біологія'][i % 5]!,
    t: 'Христофоровська-Ґжицька О. В.',
    r: i === 3 ? '12б-довга' : String(10 + i),
  }));
const EDU_GROUP = {
  own: 0,
  groups: [{ name: '11-А' }],
  bells: EDU_BELLS,
  lessons: eduLessons(0),
  subs: [{ g: 0, date: '2026-12-15', n: 5, x: true as const }],
  holidays: [],
};
const EDU_ALL = {
  own: null,
  groups: Array.from({ length: 12 }, (_, i) => ({ name: `${5 + (i % 7)}-${'АБВГ'[i % 4]}` })),
  bells: EDU_BELLS,
  lessons: Array.from({ length: 12 }, (_, g) => eduLessons(g)).flat(),
  subs: [],
  holidays: [],
};
const EDU_HOLIDAY = {
  ...EDU_GROUP,
  holidays: [{ from: '2026-12-14', to: '2026-12-16', title: 'Канікули' }],
};
const EDU_TEXT = ['.edu-subject', '.edu-li-time', '.edu-card-meta'];
// The training board of the product `sport` (ADR 0052). FIXED is Tuesday 12:00 in Kyiv: two sessions are going on.
const SPORT_LONG_SECTION = 'Спортивна гімнастика та акробатика для дітей молодшого шкільного віку';
const SPORT_SESSIONS = [
  {
    k: 0,
    v: 0,
    d: 2,
    f: '11:00',
    e: '12:30',
    c: 'Христофоровська-Ґжицька О. В.',
    o: SPORT_LONG_SECTION,
  },
  { k: 1, v: 0, d: 2, f: '11:30', e: '13:00', c: 'Бондаренко' },
  { k: 1, v: 0, d: 2, f: '13:30', e: '14:30' },
  { k: 0, v: 0, d: 2, f: '15:00', e: '16:00' },
  { k: 2, v: 0, d: 2, f: '17:00', e: '18:00', c: 'Шевченко' },
];
const SPORT_VENUES = [
  { name: 'Великий спортивний зал №1 імені Героїв України', cap: 60 },
  { name: 'Басейн' },
];
const SPORT_SECTIONS = [
  { name: SPORT_LONG_SECTION, a: 6, b: 9, l: 'Початківці' },
  { name: 'Волейбол', a: 14 },
  { name: 'Плавання', a: 10, b: 14 },
];
const SPORT_VENUE = {
  own: 0,
  venues: SPORT_VENUES,
  sections: SPORT_SECTIONS,
  sessions: SPORT_SESSIONS,
  changes: [{ i: 1, date: '2026-12-15', x: true as const }],
  holidays: [],
};
const SPORT_ALL = {
  ...SPORT_VENUE,
  own: null,
  venues: Array.from({ length: 10 }, (_, i) => ({ name: `Зал ${i + 1}` })),
  sessions: Array.from({ length: 10 }, (_, v) => ({
    k: v % 3,
    v,
    d: 2,
    f: '11:00',
    e: '12:30',
    c: 'Тренер',
  })),
  changes: [],
};
// Ten and more sessions on one day: five of them running at 12:00, the rest later (the lists must page, not cut).
const SPORT_MANY = {
  ...SPORT_VENUE,
  changes: [],
  sessions: [
    ...Array.from({ length: 5 }, (_, i) => ({
      k: i % 3,
      v: 0,
      d: 2,
      f: '11:00',
      e: '12:30',
      c: `Тренер із довгим прізвищем ${i + 1}`,
    })),
    ...Array.from({ length: 9 }, (_, i) => ({
      k: i % 3,
      v: 0,
      d: 2,
      f: `${13 + Math.floor(i / 3)}:${i % 3 === 0 ? '00' : i % 3 === 1 ? '20' : '40'}`,
      e: `${13 + Math.floor(i / 3)}:${i % 3 === 0 ? '15' : i % 3 === 1 ? '35' : '55'}`,
    })),
  ],
};
const SPORT_MANY_ALL = {
  ...SPORT_ALL,
  venues: Array.from({ length: 25 }, (_, i) => ({
    name: `Зал ${i + 1} з довгою назвою для перевірки`,
  })),
  sessions: Array.from({ length: 25 }, (_, v) => ({
    k: v % 3,
    v,
    d: 2,
    f: '11:00',
    e: '12:30',
    c: 'Тренер',
  })),
};
/** Nothing of a sport board is cut or scrolls: cards and lists end inside their boxes. */
async function expectSportFits(page: Page, label: string) {
  const broken = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      '.sport-card, .sport-day, .sport-left-col',
    )) {
      if (el.scrollHeight > el.clientHeight + 1)
        out.push(`${el.className} ${el.scrollHeight}>${el.clientHeight}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      '[data-testid="sport-list"], [data-testid="sport-all"]',
    )) {
      const area = el.closest('.sector-area') as HTMLElement | null;
      if (area && el.getBoundingClientRect().bottom > area.getBoundingClientRect().bottom + 1) {
        out.push(`${el.dataset.testid} runs out of its area`);
      }
    }
    return out;
  });
  expect(broken, label).toEqual([]);
}
// The poster board of the product `culture` (ADR 0053). FIXED is Tuesday 2026-12-15, 12:00 in Kyiv.
const CULTURE_LONG_EVENT =
  'Міжнародний фестиваль сучасного театру та хореографії імені Лесі Українки: гала-концерт';
const CULTURE_VENUES = [
  { name: 'Велика сцена Національного академічного театру імені Івана Франка', cap: 600 },
  { name: 'Камерний зал' },
];
const CULTURE_EVENTS = [
  { t: CULTURE_LONG_EVENT, k: 'Фестиваль', a: '12+', m: 90 },
  { t: 'Кіт у чоботях', k: 'Вистава', a: '0+', m: 60 },
  { t: 'Нічний показ', a: '18+' },
];
const CULTURE_SHOWS = [
  { n: 0, v: 0, d: '2026-12-15', f: '11:00', e: '12:30', p: '350–1200 грн' },
  { n: 1, v: 1, d: '2026-12-15', f: '11:30', e: '12:30', s: 4 },
  { n: 1, v: 1, d: '2026-12-15', f: '13:00', e: '14:00', s: 1 },
  { n: 2, v: 0, d: '2026-12-15', f: '15:00', e: '17:00', s: 2, o: 'Захворів виконавець' },
  { n: 1, v: 1, d: '2026-12-15', f: '18:00', e: '19:00', s: 3, o: 'На 20 грудня' },
  { n: 0, v: 0, d: '2026-12-16', f: '19:00', e: '21:00' },
  { n: 1, v: 1, d: '2026-12-17', f: '12:00', e: '13:00' },
];
const CULTURE_ALL = {
  own: null,
  hz: 3,
  venues: CULTURE_VENUES,
  events: CULTURE_EVENTS,
  shows: CULTURE_SHOWS,
  holidays: [],
};
const CULTURE_HALL = { ...CULTURE_ALL, own: 0 };
const CULTURE_TEXT = [
  '.culture-name',
  '.culture-li-time',
  '.culture-meta',
  '.culture-card-title',
  '.culture-day-head',
  '.culture-mark',
  '.culture-note',
  '.culture-age',
];
/** Six shows run at once with every state: the cards turn tight and the state words must stay. */
const CULTURE_CROWD = {
  ...CULTURE_ALL,
  shows: [0, 1, 0, 1, 0, 1].map((v, i) => ({
    n: i % 3,
    v,
    d: '2026-12-15',
    f: '11:00',
    e: '12:30',
    ...([1, 4, 1, 4, 2, 3][i]! > 0 ? { s: [1, 4, 1, 4, 2, 3][i]! } : {}),
    ...(i === 3 ? { o: 'На 20 грудня' } : {}),
  })),
};
/** Nothing of a culture board is cut or scrolls: cards and lists end inside their boxes. */
async function expectCultureFits(page: Page, label: string) {
  const broken = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      '.culture-card, .culture-day, .culture-left-col',
    )) {
      if (el.scrollHeight > el.clientHeight + 1)
        out.push(`${el.className} ${el.scrollHeight}>${el.clientHeight}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid="culture-list"]')) {
      const area = el.closest('.sector-area') as HTMLElement | null;
      if (area && el.getBoundingClientRect().bottom > area.getBoundingClientRect().bottom + 1) {
        out.push('culture-list runs out of its area');
      }
    }
    return out;
  });
  expect(broken, label).toEqual([]);
}
// The departures board of the product `transport` (ADR 0054). FIXED is Tuesday 2026-12-15, 12:00 in Kyiv.
const TRANSPORT_LONG_DESTINATION =
  'Міжміський експрес Київ — Львів через Житомир, Рівне та Броди з посадкою на привокзальній площі';
const TRANSPORT_STOPS = [
  { name: 'Центральний автовокзал імені Героїв Небесної Сотні' },
  { name: 'Вокзал' },
];
const TRANSPORT_ROUTES = [
  { name: '101', c: 'Захід-Транс', d: TRANSPORT_LONG_DESTINATION },
  { name: 'Інтерсіті-720', c: 'Укрзалізниця', k: 1, d: 'Одеса' },
  { name: '7', k: 2, d: 'Центр' },
];
// Weekly (every day, 127) departures; the codes of the state: 1 boarding, 2 departed, 3 delayed, 4 cancelled.
const TRANSPORT_DEPS = [
  { r: 0, s: 0, w: 127, f: '12:05', p: '2' },
  {
    r: 1,
    s: 1,
    w: 127,
    f: '12:15',
    p: '4',
    c: 3,
    m: 40,
    o: 'Затримка через ремонт колії на ділянці',
  },
  { r: 2, s: 0, w: 127, f: '12:20', c: 4 },
  { r: 0, s: 0, w: 127, f: '12:30', p: '2', c: 1, o: 'Посадка з боку площі' },
  { r: 1, s: 1, w: 127, f: '12:45', p: '10' },
  { r: 2, s: 0, w: 127, f: '13:10' },
  { r: 0, s: 0, w: 127, f: '13:30', p: '2' },
  { r: 1, s: 1, w: 127, f: '14:00', p: '4' },
];
const TRANSPORT_ALL = {
  own: null,
  ps: 10,
  soon: 10,
  hz: 6,
  stops: TRANSPORT_STOPS,
  routes: TRANSPORT_ROUTES,
  deps: TRANSPORT_DEPS,
  changes: [],
  holidays: [],
};
const TRANSPORT_STOP = { ...TRANSPORT_ALL, own: 0 };
const TRANSPORT_GROUPED = { ...TRANSPORT_ALL, g: 1 };
const TRANSPORT_TEXT = [
  '.transport-route',
  '.transport-dest',
  '.transport-mark',
  '.transport-time-main',
  '.transport-note',
];
/** The card "next departure" gives way to a marked first row when the page is too short (large letters). */
async function expectNextShown(page: Page, text: string, label: string) {
  const card = page.getByTestId('transport-next');
  if (await card.count()) {
    await expect(card, label).toContainText(text);
    await expectTextFloor(page, ['.transport-next-name'], label);
  } else {
    await expect(
      page.locator('.sector-area > table:not(.sector-measure) .is-lead'),
      label,
    ).toContainText(text);
  }
}
/** Nothing of a transport board is cut or scrolls: the list ends inside its area. */
async function expectTransportFits(page: Page, label: string) {
  const broken = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('.transport-view, .transport-next')) {
      if (el.scrollHeight > el.clientHeight + 1)
        out.push(`${el.className} ${el.scrollHeight}>${el.clientHeight}`);
    }
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid="transport-list"]')) {
      const area = el.closest('.sector-area') as HTMLElement | null;
      if (area && el.getBoundingClientRect().bottom > area.getBoundingClientRect().bottom + 1) {
        out.push('transport-list runs out of its area');
      }
    }
    return out;
  });
  expect(broken, label).toEqual([]);
}
const SPORT_TEXT = ['.sport-name', '.sport-li-time', '.sport-meta', '.sport-coach'];
const SCHEDULE_TEXT = ['.c-name', '.c-spec'];
const SCENARIOS: Scenario[] = [
  {
    name: 'education: a group, long subject and room',
    ready: '[data-testid="edu-group-view"]',
    state: (look) => stateOf(look, { floor: null, edu: EDU_GROUP }),
    floor: EDU_TEXT,
    extra: async (page, look) => {
      await expectNoSidewaysScroll(page, 'education group');
      // The marker of the current lesson is a word and aria-current, not only a colour.
      await expect(page.locator('.edu-li[aria-current="true"]')).toHaveCount(1);
      await expect(page.locator('.edu-li[aria-current="true"] .edu-now-badge')).toBeVisible();
      // Time and room are never cut or wrapped; nothing in the list overflows its row.
      const broken = await page.evaluate(() =>
        [...document.querySelectorAll('.edu-li')].flatMap((li) => {
          const t = li.querySelector('.edu-li-time');
          const out: string[] = [];
          if (li.scrollWidth > li.clientWidth + 1)
            out.push(`row ${li.scrollWidth}>${li.clientWidth}`);
          if (t && t.getClientRects().length > 1) out.push('time wraps');
          return out;
        }),
      );
      expect(broken, `education group list [${look.theme}]`).toEqual([]);
    },
  },
  {
    name: 'education: all groups',
    ready: '[data-testid="edu-all"]',
    state: (look) => stateOf(look, { floor: null, edu: EDU_ALL }),
    floor: ['.edu-subject', '.edu-cell-meta'],
  },
  {
    name: 'education: holiday',
    ready: '[data-testid="edu-holiday"]',
    state: (look) => stateOf(look, { floor: null, edu: EDU_HOLIDAY }),
  },
  {
    name: 'education: no access',
    ready: '.edu-status',
    state: (look) => stateOf(look, { floor: null, edu: null }),
  },
  {
    name: 'education: red alert covers the timetable',
    ready: '.alert-screen',
    state: (look) => stateOf(look, { floor: null, edu: EDU_GROUP, alert: alertOf('red') }),
  },
  {
    name: 'sport: a venue, long names, a cancellation',
    ready: '[data-testid="sport-venue-view"]',
    state: (look) => stateOf(look, { floor: null, sport: SPORT_VENUE }),
    floor: SPORT_TEXT,
    extra: async (page, look) => {
      await expectNoSidewaysScroll(page, 'sport venue');
      // "Now" is a word and aria-current, not only a colour; a cancelled session says so in words.
      await expect(page.locator('.sport-li[aria-current="true"]').first()).toBeVisible();
      await expect(
        page.locator('.sport-li[aria-current="true"] .sport-now-badge').first(),
      ).toBeVisible();
      await expect(page.getByText('Скасовано').first()).toBeVisible();
      const broken = await page.evaluate(() =>
        [...document.querySelectorAll('.sport-li')].flatMap((li) => {
          const t = li.querySelector('.sport-li-time');
          const out: string[] = [];
          if (li.scrollWidth > li.clientWidth + 1)
            out.push(`row ${li.scrollWidth}>${li.clientWidth}`);
          if (t && t.getClientRects().length > 1) out.push('time wraps');
          return out;
        }),
      );
      expect(broken, `sport venue list [${look.theme}]`).toEqual([]);
      await expectSportFits(page, `sport venue [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'sport: ten and more sessions in one venue',
    ready: '[data-testid="sport-venue-view"]',
    state: (look) => stateOf(look, { floor: null, sport: SPORT_MANY }),
    floor: SPORT_TEXT,
    extra: async (page, look) => {
      await expectSportFits(page, `sport many [${look.theme}/${look.large}]`);
      // The cards say how many more there are instead of cutting them.
      await expect(page.locator('.sport-card-now .sport-more')).toHaveText(/ще занять: \d+/);
    },
  },
  {
    name: 'sport: 25 venues in the table',
    ready: '[data-testid="sport-all"]',
    state: (look) => stateOf(look, { floor: null, sport: SPORT_MANY_ALL }),
    floor: ['.sport-name', '.sport-cell-meta'],
    extra: async (page, look) => {
      await expectSportFits(page, `sport all [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'sport: all venues',
    ready: '[data-testid="sport-all"]',
    state: (look) => stateOf(look, { floor: null, sport: SPORT_ALL }),
    floor: ['.sport-name', '.sport-cell-meta'],
    extra: async (page, look) => {
      await expectSportFits(page, `sport all 10 [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'sport: holiday',
    ready: '[data-testid="sport-holiday"]',
    state: (look) =>
      stateOf(look, {
        floor: null,
        sport: {
          ...SPORT_VENUE,
          holidays: [{ from: '2026-12-14', to: '2026-12-16', title: 'Змагання' }],
        },
      }),
  },
  {
    name: 'sport: no access',
    ready: '.sport-status',
    state: (look) => stateOf(look, { floor: null, sport: null }),
  },
  {
    name: 'sport: red alert covers the schedule',
    ready: '.alert-screen',
    state: (look) => stateOf(look, { floor: null, sport: SPORT_VENUE, alert: alertOf('red') }),
  },
  {
    name: 'culture: all halls, long titles, statuses as words',
    ready: '[data-testid="culture-view"]',
    state: (look) => stateOf(look, { floor: null, culture: CULTURE_ALL }),
    floor: CULTURE_TEXT,
    extra: async (page, look) => {
      await expectNoSidewaysScroll(page, 'culture all');
      // A state is a word, never only a colour. The poster pages by itself, so the words are looked for in the
      // document (the measuring copy holds every row); the card "now" does not page.
      for (const word of ['Скасовано', 'Перенесено', 'Квитків немає']) {
        await expect(page.getByText(word).first()).toBeAttached();
      }
      await expect(page.locator('.culture-li[aria-current="true"]').first()).toBeAttached();
      await expect(page.locator('.culture-card-now')).toContainText('до кінця');
      await expect(page.locator('.culture-card-now')).toContainText('Вікове обмеження: 12+');
      await expectCultureFits(page, `culture all [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'culture: six shows at once, tight cards keep the state words',
    ready: '[data-testid="culture-view"]',
    state: (look) => stateOf(look, { floor: null, culture: CULTURE_CROWD }),
    floor: ['.culture-name', '.culture-mark', '.culture-age'],
    extra: async (page, look) => {
      await expectNoSidewaysScroll(page, 'culture crowd');
      // The card "now" lists what it can hold; whatever it lists keeps its state as a word, and the rest is a count.
      const marks = await page.locator('.culture-card-now .culture-mark').allTextContents();
      expect(marks.length, `marks in the tight card [${look.theme}/${look.large}]`).toBeGreaterThan(
        0,
      );
      for (const m of marks) expect(m.trim()).not.toBe('');
      const struck = await page.evaluate(() =>
        [...document.querySelectorAll('.culture-card-now .culture-up.is-off .culture-name')].every(
          (el) => getComputedStyle(el).textDecorationLine.includes('line-through'),
        ),
      );
      expect(struck).toBe(true);
      await expectCultureFits(page, `culture crowd [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'culture: one hall',
    ready: '[data-testid="culture-view"]',
    state: (look) => stateOf(look, { floor: null, culture: CULTURE_HALL }),
    floor: CULTURE_TEXT,
    extra: async (page, look) => {
      await expectCultureFits(page, `culture hall [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'culture: closed day',
    ready: '[data-testid="culture-holiday"]',
    state: (look) =>
      stateOf(look, {
        floor: null,
        culture: {
          ...CULTURE_ALL,
          holidays: [{ from: '2026-12-14', to: '2026-12-16', title: 'Санітарний день' }],
        },
      }),
  },
  {
    name: 'culture: no access',
    ready: '.culture-status',
    state: (look) => stateOf(look, { floor: null, culture: null }),
  },
  {
    name: 'culture: red alert covers the poster',
    ready: '.alert-screen',
    state: (look) => stateOf(look, { floor: null, culture: CULTURE_ALL, alert: alertOf('red') }),
  },
  {
    name: 'transport: all stops, long names, statuses as words',
    ready: '[data-testid="transport-view"]',
    state: (look) => stateOf(look, { floor: null, transport: TRANSPORT_ALL }),
    floor: TRANSPORT_TEXT,
    extra: async (page, look) => {
      await expectNoSidewaysScroll(page, 'transport all');
      // A state is a word, never only a colour; the list pages by itself, so the words are looked for in the
      // document (the measuring copy holds every row).
      for (const word of ['Скасовано', 'Посадка', 'Затримка +40 хв', 'За розкладом']) {
        await expect(page.getByText(word).first()).toBeAttached();
      }
      await expectNextShown(page, '12:05', `transport next [${look.theme}/${look.large}]`);
      await expect(page.getByText('Скоро').first()).toBeAttached();
      // A cancelled row is struck through AND carries its word.
      const struck = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            '[data-testid="transport-list"] .transport-row.is-cancelled .transport-time-main',
          ),
        ]
          .slice(0, 2)
          .every((el) => getComputedStyle(el).textDecorationLine.includes('line-through')),
      );
      expect(struck).toBe(true);
      await expectTransportFits(page, `transport all [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'transport: one stop, grouped by platform',
    ready: '[data-testid="transport-view"]',
    state: (look) => stateOf(look, { floor: null, transport: TRANSPORT_GROUPED }),
    floor: [...TRANSPORT_TEXT, '.transport-group th'],
    extra: async (page, look) => {
      await expect(page.locator('.transport-group').first()).toBeAttached();
      await expectTransportFits(page, `transport grouped [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'transport: a stop screen',
    ready: '[data-testid="transport-view"]',
    state: (look) => stateOf(look, { floor: null, transport: TRANSPORT_STOP }),
    floor: TRANSPORT_TEXT,
    extra: async (page, look) => {
      await expectTransportFits(page, `transport stop [${look.theme}/${look.large}]`);
    },
  },
  {
    name: 'transport: holiday',
    ready: '[data-testid="transport-holiday"]',
    state: (look) =>
      stateOf(look, {
        floor: null,
        transport: {
          ...TRANSPORT_ALL,
          holidays: [{ from: '2026-12-14', to: '2026-12-16', title: 'Санітарний день' }],
        },
      }),
  },
  {
    name: 'transport: no access',
    ready: '.transport-status',
    state: (look) => stateOf(look, { floor: null, transport: null }),
  },
  {
    name: 'transport: red alert covers the departures',
    ready: '.alert-screen',
    state: (look) =>
      stateOf(look, { floor: null, transport: TRANSPORT_ALL, alert: alertOf('red') }),
  },
  {
    name: 'schedule, normal data',
    ready: 'table.sched:not(.measure)',
    state: (l) => stateOf(l),
    floor: [...SCHEDULE_TEXT, '.free', '.note'],
  },
  {
    name: 'schedule, worst data (long names, notes, 24 doctors)',
    ready: 'table.sched:not(.measure)',
    state: (l) => stateOf(l, { doctors: WORST_DOCTORS }),
    floor: [...SCHEDULE_TEXT, '.free', '.note'],
  },
  {
    name: 'schedule of all floors with a queue call',
    ready: '.qbadge',
    state: (l) =>
      stateOf(l, {
        floor: null,
        queue: {
          ok: true,
          updatedAt: FIXED,
          calls: [
            { ticket: 'A-40', cabinet: '101' },
            { ticket: 'A-41', cabinet: '201' },
          ],
        },
      }),
    floor: [...SCHEDULE_TEXT, '.free', '.note'],
  },
  {
    name: 'yellow alert',
    ready: '.alert-screen',
    state: (l) => stateOf(l, { alert: alertOf('yellow') }),
    floor: ['.alert-address'],
  },
  {
    name: 'red alert (all floors, the list of shelters)',
    ready: '.alert-screen',
    state: (l) =>
      stateOf(l, { floor: null, alert: alertOf('red'), shelters: SHELTERS.slice(0, 3) }),
    floor: ['.alert-address'],
  },
  {
    name: 'all-clear',
    ready: '.alert-clear',
    state: (l) =>
      stateOf(l, {
        alert: alertOf('none', {
          since: null,
          clearedAt: new Date(Date.parse(FIXED) - 5_000).toISOString(),
        }),
      }),
  },
  {
    name: 'shelter list of two or more pages (all floors, long addresses)',
    ready: '.alert-shelters',
    state: (l) => stateOf(l, { floor: null, alert: alertOf('red'), shelters: SHELTERS }),
    floor: ['.alert-address'],
    extra: async (page) => {
      await expect(page.locator('.alert-pager'), 'a pager of 2+ pages').toBeVisible();
    },
  },
  {
    name: '"Доступ завершено"',
    ready: '.closed',
    state: (l) => stateOf(l, { closed: true }),
  },
  {
    name: 'moving line',
    ready: '.ticker',
    state: (l) =>
      stateOf(l, {
        ticker: { speed: 'normal', texts: { uk: 'Графік роботи змінено: перегляньте оголошення' } },
      }),
    floor: SCHEDULE_TEXT,
  },
];

for (const sc of SCENARIOS) {
  test(`board: ${sc.name}: 3 themes x normal / large letters`, async ({ browser }) => {
    test.setTimeout(240_000);
    for (const theme of THEMES)
      for (const large of LARGE) {
        const look = { theme, large };
        const label = `${sc.name} [${theme}${large ? ', large' : ''}]`;
        const board = await openBoard(browser, sc.state(look), sc.ready);
        try {
          await expectClean(board.page, label);
          if (sc.floor) await expectTextFloor(board.page, sc.floor, label);
          await sc.extra?.(board.page, look);
        } finally {
          await board.context.close();
        }
      }
  });
}

test('board: yellow and red alert in English (the rotation shows every enabled language)', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  for (const theme of THEMES)
    for (const level of ['yellow', 'red'] as const) {
      const look = { theme, large: false };
      const board = await openBoard(
        browser,
        stateOf(look, { alert: alertOf(level), langs: ['en'] }),
        '.alert-screen',
      );
      try {
        await expect(board.page.locator('.stage')).toHaveAttribute('lang', 'en');
        await expectClean(board.page, `${level} alert in English [${theme}]`);
      } finally {
        await board.context.close();
      }
    }
});

test('board: pairing code', async ({ browser }) => {
  test.setTimeout(60_000);
  const board = await openBoard(browser, null, '.pair-code');
  try {
    await expectClean(board.page, 'pairing code');
    const px = await board.page
      .locator('.pair-code')
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize));
    expect(px, 'the code is large').toBeGreaterThanOrEqual(FLOOR_PX);
  } finally {
    await board.context.close();
  }
});

test('board: offline badge "Офлайн з HH:MM" (saved copy of the schedule)', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const theme of THEMES) {
    const look = { theme, large: false };
    const first = await openBoard(browser, stateOf(look), 'table.sched:not(.measure)');
    try {
      // The copy is saved; the link is lost; the page is opened again (a power cut and a restart).
      first.net.down = true;
      await first.page.reload();
      await expect(first.page.locator('.offline-badge')).toContainText('Офлайн з', {
        timeout: 20_000,
      });
      await expect(first.page.locator('table.sched:not(.measure)').first()).toBeVisible();
      await settle(first.page);
      await expectClean(first.page, `offline board [${theme}]`);
    } finally {
      await first.context.close();
    }
  }
});

test('board: reduced motion keeps the alert and the moving line still', async ({ browser }) => {
  test.setTimeout(120_000);
  for (const level of ['yellow', 'red'] as const) {
    const look = { theme: 'blue' as const, large: false };
    const board = await openBoard(
      browser,
      stateOf(look, { alert: alertOf(level) }),
      '.alert-screen',
      { reducedMotion: true },
    );
    try {
      const animated = await board.page.evaluate(() => {
        const names: string[] = [];
        for (const el of document.querySelectorAll('*')) {
          for (const pseudo of [null, '::before', '::after'])
            names.push(getComputedStyle(el, pseudo).animationName);
        }
        return names.filter((n) => n !== 'none');
      });
      expect(animated, `${level}: no CSS animation under reduced motion`).toEqual([]);
      await expectClean(board.page, `${level} alert, reduced motion`);
    } finally {
      await board.context.close();
    }
  }
  const look = { theme: 'blue' as const, large: false };
  const ticker = await openBoard(
    browser,
    stateOf(look, { ticker: { speed: 'normal', texts: { uk: 'Рядок без руху' } } }),
    '.ticker',
    { reducedMotion: true },
  );
  try {
    await expect(ticker.page.locator('.ticker-run')).toBeHidden();
    await expect(ticker.page.locator('.ticker-still')).toBeVisible();
    await expectClean(ticker.page, 'moving line, reduced motion');
  } finally {
    await ticker.context.close();
  }
});

test('control: the board check really finds a violation (bad markup on purpose)', async ({
  browser,
}) => {
  const look = { theme: 'blue' as const, large: false };
  const board = await openBoard(browser, stateOf(look), 'table.sched:not(.measure)');
  try {
    await board.page.evaluate(() => {
      const bad = document.createElement('div');
      bad.innerHTML =
        '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">' +
        '<button></button><p style="color:#ccc;background:#fff">low contrast</p>';
      document.body.appendChild(bad);
    });
    const found = await axeViolations(board.page);
    expect(found.length, found.join('\n')).toBeGreaterThan(0);
    expect(found.join('\n')).toMatch(/image-alt|button-name|color-contrast/);
  } finally {
    await board.context.close();
  }
});

// ---------------------------------------------------------------------------------------------
// 2. The superadmin
// ---------------------------------------------------------------------------------------------

const OWNER_EMAIL = `a11y-owner-${RUN}@platform.example`;
const OWNER_PASSWORD = 'e2e-platform-password';
const CLIENT_NAME =
  'Обласний спеціалізований медичний центр кардіології імені академіка Миколи Амосова (доступність)';
const SCREEN_NAME = `Табло доступності ${RUN}`;
const STATE_FILE = path.join(tmpdir(), `medtablo-a11y-superadmin-${RUN}.json`);
const WIDTHS = [1280, 375] as const;

let platformSecret = '';
let clientId = '';
let cabinetApi: AdminApi | undefined;
let pairedScreenId = '';
let platformReady = false;

function createOwner(): string {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', 'apps/server/src/platform-user-cli.ts', OWNER_EMAIL, 'Оператор', 'owner'],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: process.env.E2E_DATABASE_URL,
        PLATFORM_KEY_SECRET,
        PLATFORM_USER_PASSWORD: OWNER_PASSWORD,
      },
    },
  );
  const secret = /Secret: ([A-Z2-7]+)/.exec(out)?.[1];
  if (!secret) throw new Error('the command printed no secret');
  return secret;
}

const platformApi = (page: Page, method: string, url: string, body: unknown) =>
  page.evaluate(
    async ([m, u, b]) => {
      const res = await fetch(u as string, {
        method: m as string,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(b),
      });
      return { status: res.status, body: (await res.json()) as Record<string, string> };
    },
    [method, url, body] as const,
  );

/** One sign-in for the whole group (a code works once); the session goes to a file for the tests. */
async function preparePlatform(browser: Browser): Promise<void> {
  if (platformReady) return;
  const base = process.env.E2E_PLATFORM_URL!;
  platformSecret = createOwner();
  const context = await browser.newContext({
    locale: 'uk-UA',
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  try {
    await page.goto(base);
    await page.getByLabel('Email').fill(OWNER_EMAIL);
    await page.getByLabel('Пароль').fill(OWNER_PASSWORD);
    await page
      .getByLabel('Код із застосунку')
      .fill(totpCode(base32Decode(platformSecret), totpStep(Date.now())));
    await loginGate();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();

    const made = await platformApi(page, 'POST', '/api/platform/clients', {
      name: CLIENT_NAME,
      edrpou: '40123456',
      region: 10,
      reason: 'a11y',
    });
    expect(made.status).toBe(201);
    clientId = made.body.id!;
    await platformApi(page, 'POST', `/api/platform/clients/${clientId}/branches`, {
      name: 'Амбулаторія с. Гора',
      address: 'вул. Лікарняна, 5',
      reason: 'a11y',
    });
    const grant = await platformApi(
      page,
      'POST',
      `/api/platform/clients/${clientId}/entitlements`,
      {
        productCode: 'medical',
        planId: null,
        kind: 'subscription',
        status: 'active',
        startsOn: '2026-12-01',
        endsOn: '2099-01-31',
        limits: { screens: 3, branches: 2, users: 5 },
        options: ['queue'],
        branchIds: [],
        priceKop: 125_050,
        discountPct: 0,
        note: 'Договір № 7',
        reason: 'a11y',
      },
    );
    expect(grant.status).toBe(201);
    await context.storageState({ path: STATE_FILE });
  } finally {
    await context.close();
  }
  // A paired screen for the "Екрани" section: a board of the cabinet's own organization.
  cabinetApi = await adminApi(process.env.E2E_ADMIN_URL!, process.env.E2E_ADMIN_URL!);
  const tv = await browser.newContext({ locale: 'uk-UA' });
  try {
    const board = await tv.newPage();
    await board.goto(process.env.E2E_PLAYER_URL!);
    pairedScreenId = await cabinetApi.pair(
      await pairingCode(board),
      SCREEN_NAME,
      await cabinetApi.floorId(1),
    );
  } finally {
    await tv.close();
  }
  platformReady = true;
}

async function platformPage(browser: Browser, width: number): Promise<Page> {
  const context = await browser.newContext({
    locale: 'uk-UA',
    storageState: STATE_FILE,
    viewport: { width, height: 900 },
  });
  return context.newPage();
}

async function goSection(page: Page, hash: string, heading: string, level = 1): Promise<void> {
  await page.goto(`${process.env.E2E_PLATFORM_URL!}#/${hash}`);
  await expect(page.getByRole('heading', { level, name: heading })).toBeVisible();
  await page.waitForLoadState('networkidle');
}

test.describe('superadmin', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    await preparePlatform(browser);
  });
  test.afterAll(async () => {
    if (cabinetApi) {
      if (pairedScreenId) await cabinetApi.deleteScreen(pairedScreenId).catch(() => {});
      await cabinetApi.dispose();
    }
  });

  for (const width of WIDTHS) {
    const sections: {
      name: string;
      hash: () => string;
      heading: string;
      level?: number;
      ready?: (p: Page) => Locator;
    }[] = [
      { name: 'overview', hash: () => 'dashboard', heading: 'Огляд' },
      { name: 'client list', hash: () => 'clients', heading: 'Клієнти' },
      { name: 'new client', hash: () => 'clients/new', heading: 'Новий клієнт', level: 2 },
      { name: 'client card', hash: () => `clients/${clientId}`, heading: CLIENT_NAME, level: 2 },
      {
        name: 'grant access',
        hash: () => `clients/${clientId}/grant`,
        heading: 'Видати доступ',
        level: 2,
      },
      { name: 'screens', hash: () => 'screens', heading: 'Екрани' },
      { name: 'products', hash: () => 'products', heading: 'Продукти' },
      { name: 'android', hash: () => 'apk', heading: 'Android' },
      { name: 'monitoring', hash: () => 'monitoring', heading: 'Моніторинг' },
      { name: 'team', hash: () => 'team', heading: 'Команда' },
      { name: 'journal', hash: () => 'journal', heading: 'Журнал' },
    ];
    for (const s of sections)
      test(`superadmin ${width}: ${s.name}`, async ({ browser }) => {
        const page = await platformPage(browser, width);
        try {
          await goSection(page, s.hash(), s.heading, s.level ?? 1);
          await expectClean(page, `${s.name} at ${width}`);
          await expectNoSidewaysScroll(page, `${s.name} at ${width}`);
        } finally {
          await page.context().close();
        }
      });

    test(`superadmin ${width}: client card dialogs (extend, status) and the grant form error`, async ({
      browser,
    }) => {
      const page = await platformPage(browser, width);
      try {
        await goSection(page, `clients/${clientId}`, CLIENT_NAME, 2);
        const extendBtn = page.getByRole('button', { name: 'Продовжити', exact: true }).first();
        await extendBtn.click();
        const extend = page.getByRole('dialog', { name: 'Продовжити доступ' });
        await expect(extend).toBeVisible();
        await page.getByLabel('3 місяці').check();
        await page.getByLabel('Коментар').fill('Рахунок № 12');
        await expectClean(page, `extend dialog at ${width}`);
        await expectNoSidewaysScroll(page, `extend dialog at ${width}`);
        await page.keyboard.press('Escape');
        await expect(extend).toBeHidden();
        await expect(extendBtn, 'focus returns to the opener after Esc (extend)').toBeFocused();

        const statusBtn = page.getByRole('button', { name: 'Змінити статус' }).first();
        await statusBtn.click();
        const status = page.getByRole('dialog', { name: 'Змінити статус' });
        await expect(status).toBeVisible();
        await status.getByLabel('Новий статус').selectOption('closed');
        await status.getByRole('button', { name: 'Змінити статус' }).click();
        // The error state of the dialog: a required field is empty.
        await expectClean(page, `status dialog with an error at ${width}`);
        await expectNoSidewaysScroll(page, `status dialog at ${width}`);
        await page.keyboard.press('Escape');
        await expect(status).toBeHidden();
        await expect(statusBtn, 'focus returns to the opener after Esc (status)').toBeFocused();

        await goSection(page, `clients/${clientId}/grant`, 'Видати доступ', 2);
        await page.getByLabel('Продукт').selectOption('medical');
        await page.getByLabel('Вибрані філії').check();
        await page.getByRole('button', { name: 'Видати доступ' }).click();
        await expect(page.getByText(/Виберіть хоча б одну філію/)).toBeVisible();
        await expectClean(page, `grant form error at ${width}`);
        await expectNoSidewaysScroll(page, `grant form error at ${width}`);
      } finally {
        await page.context().close();
      }
    });

    test(`superadmin ${width}: unpair dialog and the step-up code dialog, focus after Esc`, async ({
      browser,
    }) => {
      const page = await platformPage(browser, width);
      try {
        await goSection(page, 'screens', 'Екрани');
        await page.getByLabel(/Пошук/).fill(SCREEN_NAME);
        await page.keyboard.press('Enter');
        await expect(page.getByText(SCREEN_NAME).first()).toBeVisible();
        const opener = page.getByRole('button', { name: `Відв’язати екран «${SCREEN_NAME}»` });
        await opener.click();
        const unpair = page.getByRole('dialog').first();
        await expect(unpair).toContainText('покаже код підключення');
        await unpair.getByLabel('Причина').fill('Екран переїхав до іншого кабінету');
        await expectClean(page, `unpair dialog at ${width}`);
        await expectNoSidewaysScroll(page, `unpair dialog at ${width}`);
        // No fresh code on this session yet: the confirmation dialog is asked for on top of the form.
        await unpair.getByRole('button', { name: 'Відв’язати', exact: true }).click();
        const stepUp = page.getByRole('dialog', { name: 'Підтвердіть кодом із застосунку' });
        await expect(stepUp).toBeVisible();
        await expectClean(page, `step-up dialog at ${width}`);
        await expectNoSidewaysScroll(page, `step-up dialog at ${width}`);
        await page.keyboard.press('Escape');
        await expect(stepUp).toBeHidden();
        await expect(unpair, 'the form under the step-up dialog stays').toBeVisible();
        const active = await page.evaluate(() => {
          const el = document.activeElement;
          return `${el?.tagName} ${el?.getAttribute('aria-label') ?? el?.textContent?.slice(0, 40) ?? ''} in dialog: ${!!el?.closest('dialog, [role="dialog"]')}`;
        });
        expect(
          active,
          'focus stays inside the unpair dialog after the step-up dialog closed',
        ).toMatch(/in dialog: true/);
        await page.keyboard.press('Escape');
        await expect(unpair).toBeHidden();
        await expect(opener, 'focus returns to the opener after Esc (unpair)').toBeFocused();
      } finally {
        await page.context().close();
      }
    });
  }

  test('superadmin 375: the open drawer menu, then Esc gives the focus back', async ({
    browser,
  }) => {
    const page = await platformPage(browser, 375);
    try {
      await goSection(page, 'dashboard', 'Огляд');
      const menu = page.getByRole('button', { name: 'Меню' });
      await menu.click();
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
      await expectClean(page, 'open drawer at 375');
      await expectNoSidewaysScroll(page, 'open drawer at 375');
      await page.keyboard.press('Escape');
      await expect(menu).toBeFocused();
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
    } finally {
      await page.context().close();
    }
  });

  test('superadmin: no sideways scroll at 320 and 375 in any section, dialogs included', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    for (const width of [320, 375]) {
      const page = await platformPage(browser, width);
      try {
        for (const [hash, heading, level] of [
          ['dashboard', 'Огляд', 1],
          ['clients', 'Клієнти', 1],
          ['clients/new', 'Новий клієнт', 2],
          [`clients/${clientId}`, CLIENT_NAME, 2],
          [`clients/${clientId}/grant`, 'Видати доступ', 2],
          ['screens', 'Екрани', 1],
          ['products', 'Продукти', 1],
          ['apk', 'Android', 1],
          ['monitoring', 'Моніторинг', 1],
          ['team', 'Команда', 1],
          ['journal', 'Журнал', 1],
        ] as const) {
          await goSection(page, hash, heading, level);
          await expectNoSidewaysScroll(page, `${hash} at ${width}`);
        }
        await goSection(page, `clients/${clientId}`, CLIENT_NAME, 2);
        await page.getByRole('button', { name: 'Продовжити', exact: true }).first().click();
        await expect(page.getByRole('dialog', { name: 'Продовжити доступ' })).toBeVisible();
        await expectNoSidewaysScroll(page, `extend dialog at ${width}`);
      } finally {
        await page.context().close();
      }
    }
  });

  for (const width of WIDTHS)
    test(`superadmin ${width}: sign-in page and its error states`, async ({ browser }) => {
      const context = await browser.newContext({
        locale: 'uk-UA',
        viewport: { width, height: 800 },
      });
      const page = await context.newPage();
      try {
        await page.goto(process.env.E2E_PLATFORM_URL!);
        await expect(page.getByLabel('Email')).toBeVisible();
        await expectClean(page, `sign-in at ${width}`);
        // Failed validation: nothing is typed.
        await page.keyboard.press('Enter');
        await expect(page.getByRole('alert')).toBeVisible();
        await expectClean(page, `sign-in, failed validation at ${width}`);
        await expectNoSidewaysScroll(page, `sign-in error at ${width}`);
        // A wrong password: the server answers 401.
        await page.getByLabel('Email').fill(`nobody-${RUN}@platform.example`);
        await page.getByLabel('Пароль').fill('wrong-password-12345');
        await page.getByLabel('Код із застосунку').fill('123456');
        await loginGate();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('alert')).toBeVisible();
        await expect(page.getByLabel('Email')).toHaveAttribute('aria-invalid', 'true');
        await expectClean(page, `sign-in, refused at ${width}`);
        await expectNoSidewaysScroll(page, `sign-in refused at ${width}`);
      } finally {
        await context.close();
      }
    });
});

// ---------------------------------------------------------------------------------------------
// 3. The cabinet
// ---------------------------------------------------------------------------------------------

const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const DAY = 86_400_000;
const CAB_WIDTHS = [1280, 375] as const;

async function withDb<T>(fn: (db: ReturnType<typeof createPrisma>) => Promise<T>): Promise<T> {
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

type Access = 'active' | 'suspended' | 'closed' | 'not_started';
const orgs = new Map<Access, SecondOrg & { suffix: string }>();
let verifyUserId = '';
const VERIFY_LOGIN = `a11y-verify-${RUN}`;

test.describe('cabinet', () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    let oblast = 0;
    for (const access of ['active', 'suspended', 'closed', 'not_started'] as const) {
      const suffix = `_a11y${access.replace('_', '')}${RUN}`;
      const org = await createSecondOrg(((oblast += 2) % 20) + 1, suffix);
      orgs.set(access, { ...org, suffix });
      await withDb(async (db) => {
        const base = {
          organizationId: org.id,
          productCode: 'medical',
          limits: { screens: 5, branches: 5, users: 5 },
          createdBy: 'system',
        };
        if (access === 'not_started') {
          await db.entitlement.create({
            data: {
              ...base,
              status: 'closed',
              startsAt: new Date(Date.now() - 120 * DAY),
              endsAt: new Date(Date.now() - 60 * DAY),
            },
          });
          await db.entitlement.create({
            data: {
              ...base,
              status: 'active',
              startsAt: new Date(Date.now() + 10 * DAY),
              endsAt: new Date(Date.now() + 100 * DAY),
            },
          });
        } else {
          await db.entitlement.create({
            data: {
              ...base,
              status: access,
              startsAt: new Date(Date.now() - 60 * DAY),
              endsAt: new Date(Date.now() + (access === 'active' ? 30 : -3) * DAY),
            },
          });
        }
      });
    }
    // The organization with two branches, a doctor on each and a user with an unconfirmed e-mail.
    const ok = orgs.get('active')!;
    await withDb(async (db) => {
      const first = await db.branch.create({
        data: { organizationId: ok.id, name: 'Головна філія' },
      });
      await new Promise((r) => setTimeout(r, 10));
      const second = await db.branch.create({
        data: {
          organizationId: ok.id,
          name: 'Друга філія з дуже довгою назвою для перевірки переносу',
        },
      });
      await db.floor.updateMany({ where: { organizationId: ok.id }, data: { branchId: first.id } });
      const floor1 = await db.floor.findFirstOrThrow({ where: { organizationId: ok.id } });
      const floor2 = await db.floor.create({
        data: {
          organizationId: ok.id,
          number: 2,
          name: 'Другий',
          shelter: 'Підвал Б',
          branchId: second.id,
        },
      });
      for (const [name, floorId, branchId] of [
        ['Перший Лікар Головної', floor1.id, first.id],
        ['Другий Лікар Другої', floor2.id, second.id],
      ] as const)
        await db.doctor.create({
          data: {
            organizationId: ok.id,
            floorId,
            branchId,
            spec: 'Терапевт',
            name,
            cabinet: '1',
            hours: ['08:00–14:00', '', '', '', ''],
          },
        });
      const argon2 = (await import('argon2')).default;
      verifyUserId = (
        await db.user.create({
          data: {
            organizationId: ok.id,
            login: VERIFY_LOGIN,
            role: 'admin',
            email: `a11y-${RUN}@example.org`,
            passwordHash: await argon2.hash(ORG2_PASSWORD, { type: argon2.argon2id }),
          },
        })
      ).id;
    });
  });
  test.afterAll(async () => {
    await withDb(async (db) => {
      for (const org of orgs.values()) {
        await db.entitlement.deleteMany({ where: { organizationId: org.id } });
        await db.doctor.deleteMany({ where: { organizationId: org.id } });
        await db.floor.deleteMany({ where: { organizationId: org.id } });
        await db.branch.deleteMany({ where: { organizationId: org.id } });
      }
    });
    for (const org of orgs.values()) await org.remove().catch(() => {});
  });

  async function signIn(page: Page, access: Access, login?: string): Promise<void> {
    const org = orgs.get(access)!;
    await page.goto(cabinetUrl());
    await page.getByLabel('Логін').fill(login ?? `${ORG2_LOGIN}${org.suffix}`);
    await page.getByLabel('Пароль', { exact: true }).fill(ORG2_PASSWORD);
    await loginGate();
    await page.getByLabel('Пароль', { exact: true }).press('Enter');
    // On a phone the menu is folded away (not "visible"), but it is in the page.
    await expect(page.locator('nav[aria-label="Розділи"]')).toBeAttached();
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  }

  /** Where the tabs lead, read from the navigation whether it is folded or not. */
  const tabHrefs = (page: Page) =>
    page
      .locator('nav[aria-label="Розділи"] a')
      .evaluateAll((links) => links.map((a) => a.getAttribute('href') ?? ''));

  async function cabinetPage(browser: Browser, width: number): Promise<Page> {
    const context = await browser.newContext({
      locale: 'uk-UA',
      viewport: { width, height: 900 },
    });
    return context.newPage();
  }

  for (const width of CAB_WIDTHS)
    test(`cabinet ${width}: sign-in page and its error state`, async ({ browser }) => {
      const page = await cabinetPage(browser, width);
      try {
        await page.goto(cabinetUrl());
        await expect(page.getByLabel('Логін')).toBeVisible();
        await expectClean(page, `cabinet sign-in at ${width}`);
        await page.getByLabel('Логін').fill(`nobody-${RUN}`);
        await page.getByLabel('Пароль', { exact: true }).fill('wrong-password-12345');
        await loginGate();
        await page.getByLabel('Пароль', { exact: true }).press('Enter');
        await expect(page.getByRole('alert')).toBeVisible();
        await expectClean(page, `cabinet sign-in, refused at ${width}`);
        await expectNoSidewaysScroll(page, `cabinet sign-in error at ${width}`);
      } finally {
        await page.context().close();
      }
    });

  for (const width of CAB_WIDTHS)
    test(`cabinet ${width}: every tab, the branch switcher and a dialog`, async ({ browser }) => {
      test.setTimeout(180_000);
      const page = await cabinetPage(browser, width);
      try {
        await signIn(page, 'active');
        const hrefs = await tabHrefs(page);
        expect(hrefs.length, 'the tabs are in the navigation').toBeGreaterThan(5);
        for (const href of hrefs) {
          await page.evaluate((h) => {
            location.hash = h.slice(h.indexOf('#'));
          }, href);
          await page.waitForLoadState('networkidle');
          await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
          await expectClean(page, `cabinet ${href} at ${width}`);
          await expectNoSidewaysScroll(page, `cabinet ${href} at ${width}`);
        }

        const branch = page.getByRole('group', { name: 'Продукт і філія' }).getByLabel('Філія');
        await branch.selectOption({ index: 1 });
        await expect(page.getByRole('status').filter({ hasText: 'Філія:' })).toHaveCount(1);
        await expectClean(page, `cabinet after the branch changed at ${width}`);
        await expectNoSidewaysScroll(page, `cabinet branch switcher at ${width}`);

        // A dialog: the opener gets the focus back after Esc.
        await page.evaluate(() => {
          location.hash = '#/floors';
        });
        const add = page.getByRole('button', { name: 'Додати поверх' });
        await add.click();
        await expect(page.getByLabel('Номер поверху')).toBeVisible();
        await expectClean(page, `cabinet add-floor dialog at ${width}`);
        await page.keyboard.press('Escape');
        await expect(page.getByLabel('Номер поверху')).toBeHidden();
        await expect(add, 'focus returns to the opener after Esc').toBeFocused();
      } finally {
        await page.context().close();
      }
    });

  test('cabinet: no sideways scroll at 320 on every tab', async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await cabinetPage(browser, 320);
    try {
      await signIn(page, 'active');
      const hrefs = await tabHrefs(page);
      for (const href of hrefs) {
        await page.evaluate((h) => {
          location.hash = h.slice(h.indexOf('#'));
        }, href);
        await page.waitForLoadState('networkidle');
        await expectNoSidewaysScroll(page, `cabinet ${href} at 320`);
      }
    } finally {
      await page.context().close();
    }
  });

  // ADR 0055: the board constructor in the edit panel of a screen (template, target, view-only templates, the
  // note of a closed product, the preview controls), clean for axe and without sideways scroll.
  for (const width of CAB_WIDTHS)
    test(`cabinet ${width}: the screen constructor panel (open, view-only and closed products)`, async ({
      browser,
    }) => {
      test.setTimeout(150_000);
      const suffix = `_a11ytpl${width}${RUN}`;
      const org = await createSecondOrg(3, suffix);
      const page = await cabinetPage(browser, width);
      try {
        await withDb(async (db) => {
          const base = {
            organizationId: org.id,
            limits: { screens: 5, branches: 5, users: 5 },
            startsAt: new Date(Date.now() - 60 * DAY),
            createdBy: 'system',
          };
          const endsAt = new Date(Date.now() + 60 * DAY);
          await db.entitlement.create({
            data: { ...base, productCode: 'medical', status: 'active', endsAt },
          });
          await db.entitlement.create({
            data: { ...base, productCode: 'sport', status: 'active', endsAt },
          });
          await db.entitlement.create({
            data: {
              ...base,
              productCode: 'transport',
              status: 'closed',
              endsAt: new Date(Date.now() - 3 * DAY),
            },
          });
          await db.sportVenue.create({ data: { organizationId: org.id, name: 'Басейн' } });
          await db.screen.createMany({
            data: [
              { organizationId: org.id, name: 'Вхід' },
              { organizationId: org.id, name: 'Вокзал', template: 'transport' },
            ],
          });
        });
        await signIn(page, 'active', `${ORG2_LOGIN}${suffix}`);
        await page.evaluate(() => {
          location.hash = '#/screens';
        });
        const edit = (name: string) => page.getByRole('button', { name: `Перенести: ${name}` });
        await edit('Вхід').click();
        const panel = page.getByRole('group', { name: 'Редагування екрана Вхід' });
        await expectClean(page, `constructor: medical at ${width}`);
        await panel.getByLabel('Шаблон табло екрана Вхід').selectOption('sport');
        await expect(panel.getByLabel('Зал екрана Вхід')).toBeEnabled();
        await expectClean(page, `constructor: a target to choose at ${width}`);
        // A blocked Save names the problem on the field and moves the focus there.
        // `aria-disabled` is "disabled" for Playwright's actionability checks: the click is forced on purpose.
        await panel.getByRole('button', { name: 'Зберегти' }).click({ force: true });
        await expect(panel.getByLabel('Зал екрана Вхід')).toBeFocused();
        await expect(panel.getByText('Оберіть зал')).toBeVisible();
        await expectClean(page, `constructor: a blocked Save at ${width}`);
        await expectNoSidewaysScroll(page, `constructor: sport at ${width}`);
        await panel.getByLabel('Шаблон табло екрана Вхід').selectOption('transport');
        await expect(panel.getByText(/Немає доступу до цього продукту/)).toBeVisible();
        await expectClean(page, `constructor: a view-only template at ${width}`);
        // The focus was on the target list that the template change removed: back to the template field.
        await panel.getByLabel('Шаблон табло екрана Вхід').focus();
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(edit('Вхід'), 'focus returns to the opener after Esc').toBeFocused();
        await edit('Вокзал').click();
        await expect(page.getByText(/Доступ до продукту завершено/)).toBeVisible();
        await expectClean(page, `constructor: a closed product at ${width}`);
        await expectNoSidewaysScroll(page, `constructor: a closed product at ${width}`);
      } finally {
        await page.context().close();
        await withDb(async (db) => {
          await db.entitlement.deleteMany({ where: { organizationId: org.id } });
          await db.sportVenue.deleteMany({ where: { organizationId: org.id } });
        });
        await org.remove().catch(() => undefined);
      }
    });

  for (const access of ['suspended', 'closed', 'not_started'] as const)
    for (const width of CAB_WIDTHS)
      test(`cabinet ${width}: access banner "${access}"`, async ({ browser }) => {
        test.setTimeout(90_000);
        const page = await cabinetPage(browser, width);
        try {
          await signIn(page, access);
          const banner = page.getByRole('region', { name: 'Статус доступу' });
          await expect(banner).toBeVisible();
          await expectClean(page, `${access} banner at ${width}`);
          await expectNoSidewaysScroll(page, `${access} banner at ${width}`);
          for (const hash of ['#/schedule', '#/floors']) {
            await page.evaluate((h) => {
              location.hash = h;
            }, hash);
            await page.waitForLoadState('networkidle');
            await expectClean(page, `${access} banner on ${hash} at ${width}`);
          }
          // The refused write: an error line next to a banner.
          await page.evaluate(() => {
            location.hash = '#/floors';
          });
          await page.getByRole('button', { name: 'Додати поверх' }).click();
          await page.getByLabel('Номер поверху').fill('9');
          await page.getByRole('button', { name: 'Зберегти' }).click();
          await expect(page.getByRole('alert').first()).toBeVisible();
          await expectClean(page, `${access}: refused write at ${width}`);
        } finally {
          await page.context().close();
        }
      });

  /** Plants the one-time token the way the server stores it (a SHA-256 hash). */
  async function plantToken(): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await withDb((db) =>
      db.user.update({
        where: { id: verifyUserId },
        data: {
          emailVerifyTokenHash: createHash('sha256').update(token).digest('hex'),
          emailVerifyExpiresAt: new Date(Date.now() + 3_600_000),
        },
      }),
    );
    return token;
  }

  for (const width of CAB_WIDTHS)
    test(`cabinet ${width}: e-mail confirmation page, done / invalid / failed`, async ({
      browser,
    }) => {
      test.setTimeout(90_000);
      const page = await cabinetPage(browser, width);
      try {
        const url = (hash: string) => `${cabinetUrl()}verify-email${hash}`;
        // Done: a real one-time link.
        const token = await plantToken();
        await page.goto(url(`#token=${token}`));
        await expect(page.getByRole('status')).toHaveText(/Пошту підтверджено/);
        await expectClean(page, `verify-email done at ${width}`);
        await expectNoSidewaysScroll(page, `verify-email done at ${width}`);
        // Invalid: the same link again, then no link at all.
        await page.goto(cabinetUrl());
        await page.goto(url(`#token=${token}`));
        await expect(page.getByRole('alert')).toContainText(/недійсне/);
        await expectClean(page, `verify-email invalid at ${width}`);
        await page.goto(cabinetUrl());
        await page.goto(url(''));
        await expect(page.getByRole('alert')).toContainText(/недійсне/);
        await expectClean(page, `verify-email without a link at ${width}`);
        // Failed: the server does not answer.
        await page.route('**/api/auth/email-verification/confirm', (route) =>
          route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'internal', message: 'Помилка сервера' } }),
          }),
        );
        await page.goto(cabinetUrl());
        await page.goto(url(`#token=${randomBytes(32).toString('base64url')}`));
        await expect(page.getByRole('alert')).toBeVisible();
        await expectClean(page, `verify-email failed at ${width}`);
        await expectNoSidewaysScroll(page, `verify-email failed at ${width}`);
      } finally {
        await page.context().close();
      }
    });
});

// ---------------------------------------------------------------------------------------------
// 4. Partners: the platform's screens and the partner's own cabinet (ADR 0050), at 360/768/900/1280
// ---------------------------------------------------------------------------------------------

const P_WIDTHS = [360, 768, 900, 1280] as const;
const P_OWNER = `a11y-partners-owner-${RUN}@platform.example`;
const P_LOGIN = `a11y-partner-${RUN}@partner.example`;
const P_NAME = `Партнер доступності ${RUN}`;
const P_CLIENT =
  'Обласний спеціалізований медичний центр кардіології імені академіка Миколи Амосова (партнер)';
const P_OWNER_STATE = path.join(tmpdir(), `medtablo-a11y-partners-owner-${RUN}.json`);
const P_PARTNER_STATE = path.join(tmpdir(), `medtablo-a11y-partners-login-${RUN}.json`);
let partnerId = '';
let partnersReady = false;

async function statePage(browser: Browser, state: string, width: number): Promise<Page> {
  const context = await browser.newContext({
    locale: 'uk-UA',
    storageState: state,
    viewport: { width, height: 900 },
  });
  return context.newPage();
}

async function preparePartners(browser: Browser): Promise<void> {
  if (partnersReady) return;
  const base = process.env.E2E_PLATFORM_URL!;
  const secret = createStaff(P_OWNER, 'owner');
  const db = createPrisma(process.env.E2E_DATABASE_URL!);
  const plan = await db.plan.create({
    data: {
      name: `План доступності ${RUN}`,
      productCodes: ['medical'],
      priceKind: 'per_screen',
      priceKop: 49_000,
      period: 'month',
      limits: { screens: 4, branches: 2, users: 6 },
      defaultOptions: ['queue'],
    },
  });
  await db.$disconnect();
  const ownerContext = await browser.newContext({ locale: 'uk-UA' });
  const owner = await ownerContext.newPage();
  const personContext = await browser.newContext({ locale: 'uk-UA' });
  const person = await personContext.newPage();
  try {
    await owner.goto(base);
    await owner.getByLabel('Email').fill(P_OWNER);
    await owner.getByLabel('Пароль').fill(STAFF_PASSWORD);
    await owner
      .getByLabel('Код із застосунку')
      .fill(totpCode(base32Decode(secret), totpStep(Date.now())));
    await loginGate();
    await owner.keyboard.press('Enter');
    await expect(owner.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();
    await stepUpViaApi(owner, secret);

    const made = await platformApi(owner, 'POST', '/api/platform/partners', {
      name: P_NAME,
      maxClients: 5,
      maxAccesses: 5,
      rateKind: 'commission',
      rateBp: 1250,
      reason: 'a11y',
    });
    expect(made.status).toBe(201);
    partnerId = made.body.id!;
    const invited = await platformApi(owner, 'POST', `/api/platform/partners/${partnerId}/users`, {
      email: P_LOGIN,
      name: 'Керівник партнера',
      reason: 'a11y',
    });
    expect(invited.status).toBe(201);

    await person.goto(invited.body.link!);
    await person.getByLabel('Пароль', { exact: true }).fill(STAFF_PASSWORD);
    await person.getByLabel('Повторіть пароль').fill(STAFF_PASSWORD);
    await person.keyboard.press('Enter');
    const key = base32Decode(
      (await person.getByLabel('Ключ для ручного введення').innerText()).replaceAll(/\s/g, ''),
    );
    await person.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now()) - 1));
    await loginGate();
    await person.keyboard.press('Enter');
    await expect(person.getByRole('heading', { name: 'Доступ активовано' })).toBeVisible();
    await person.goto(base);
    await person.getByLabel('Email').fill(P_LOGIN);
    await person.getByLabel('Пароль').fill(STAFF_PASSWORD);
    await person.getByLabel('Код із застосунку').fill(totpCode(key, totpStep(Date.now())));
    await loginGate();
    await person.keyboard.press('Enter');
    await expect(person.getByRole('heading', { level: 1, name: 'Мої клієнти' })).toBeVisible();

    const client = await platformApi(person, 'POST', '/api/platform/partner/clients', {
      name: P_CLIENT,
      edrpou: '40123456',
      region: 10,
      contacts: { person: 'Іван Петренко' },
      reason: 'a11y',
    });
    expect(client.status).toBe(201);
    const today = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const grant = await platformApi(
      person,
      'POST',
      `/api/platform/partner/clients/${client.body.id}/entitlements`,
      {
        productCode: 'medical',
        planId: plan.id,
        status: 'trial',
        startsOn: today,
        endsOn: end,
        note: 'Пробний період',
        reason: 'a11y',
      },
    );
    expect(grant.status).toBe(201);
    const accrual = await platformApi(
      owner,
      'POST',
      `/api/platform/partners/${partnerId}/accruals`,
      {
        clientId: client.body.id,
        baseKop: 123_456,
        reason: 'a11y',
      },
    );
    expect(accrual.status).toBe(201);
    await ownerContext.storageState({ path: P_OWNER_STATE });
    await personContext.storageState({ path: P_PARTNER_STATE });
  } finally {
    await ownerContext.close();
    await personContext.close();
  }
  partnersReady = true;
}

test.describe('partners', () => {
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240_000);
    await preparePartners(browser);
  });

  for (const width of P_WIDTHS) {
    const screens: {
      name: string;
      state: string;
      hash: () => string;
      heading: string;
      level?: number;
    }[] = [
      { name: 'partner list', state: P_OWNER_STATE, hash: () => 'partners', heading: 'Партнери' },
      {
        name: 'partner report',
        state: P_OWNER_STATE,
        hash: () => 'partners/report',
        heading: 'Звіт по партнерах',
        level: 2,
      },
      {
        name: 'partner card',
        state: P_OWNER_STATE,
        hash: () => `partners/${partnerId}`,
        heading: P_NAME,
        level: 2,
      },
      {
        name: 'my clients',
        state: P_PARTNER_STATE,
        hash: () => 'my-clients',
        heading: 'Мої клієнти',
      },
      { name: 'my sales', state: P_PARTNER_STATE, hash: () => 'my-sales', heading: 'Мої продажі' },
    ];
    for (const s of screens)
      test(`partners ${width}: ${s.name}`, async ({ browser }) => {
        const page = await statePage(browser, s.state, width);
        try {
          await goSection(page, s.hash(), s.heading, s.level ?? 1);
          await expectClean(page, `${s.name} at ${width}`);
          await expectNoSidewaysScroll(page, `${s.name} at ${width}`);
        } finally {
          await page.context().close();
        }
      });

    test(`partners ${width}: the client card of a partner, its dialogs and the focus after Esc`, async ({
      browser,
    }) => {
      const page = await statePage(browser, P_PARTNER_STATE, width);
      try {
        await goSection(page, 'my-clients', 'Мої клієнти');
        await page.getByRole('link', { name: P_CLIENT }).click();
        await expect(page.getByRole('heading', { level: 2, name: P_CLIENT })).toBeFocused();
        await expectClean(page, `my client card at ${width}`);
        await expectNoSidewaysScroll(page, `my client card at ${width}`);
        for (const [opener, title, submit] of [
          ['Видати доступ', 'Видати доступ', 'Видати'],
          ['Запросити власника закладу', 'Запросити власника закладу', 'Надіслати запрошення'],
        ] as const) {
          const button = page.getByRole('button', { name: opener });
          if (opener === 'Видати доступ') {
            // Unavailable (aria-disabled) until the plans are loaded.
            await expect(button).toHaveAttribute('aria-disabled', 'false');
          }
          await button.click();
          const dialog = page.getByRole('dialog', { name: title });
          await expect(dialog).toBeVisible();
          await dialog.getByRole('button', { name: submit }).click();
          // The error state: the reason (and the first required field) is named.
          await expect(dialog.getByRole('alert').first()).toBeVisible();
          await expectClean(page, `${title} dialog at ${width}`);
          await expectNoSidewaysScroll(page, `${title} dialog at ${width}`);
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();
          await expect(button, `focus returns to "${opener}"`).toBeFocused();
        }
        await goSection(page, 'my-clients', 'Мої клієнти');
        const add = page.getByRole('button', { name: 'Новий клієнт' });
        await add.click();
        const dialog = page.getByRole('dialog', { name: 'Новий клієнт' });
        await dialog.getByRole('button', { name: 'Створити' }).click();
        await expect(dialog.getByRole('alert').first()).toBeVisible();
        await expectClean(page, `new client dialog at ${width}`);
        await expectNoSidewaysScroll(page, `new client dialog at ${width}`);
        await page.keyboard.press('Escape');
        await expect(add).toBeFocused();
      } finally {
        await page.context().close();
      }
    });

    test(`partners ${width}: the platform's dialogs (new partner, accrual, assign) and the focus after Esc`, async ({
      browser,
    }) => {
      const page = await statePage(browser, P_OWNER_STATE, width);
      try {
        await goSection(page, 'partners', 'Партнери');
        const add = page.getByRole('button', { name: 'Новий партнер' });
        await add.click();
        const form = page.getByRole('dialog', { name: 'Новий партнер' });
        await form.getByLabel('Причина').fill('перевірка');
        await form.getByRole('button', { name: 'Створити' }).click();
        await expect(form.getByText('Вкажіть назву')).toBeVisible();
        await expectClean(page, `new partner dialog at ${width}`);
        await expectNoSidewaysScroll(page, `new partner dialog at ${width}`);
        await page.keyboard.press('Escape');
        await expect(add).toBeFocused();

        await goSection(page, `partners/${partnerId}`, P_NAME, 2);
        for (const [opener, title, submit] of [
          ['Нарахувати', 'Нарахування партнеру', 'Нарахувати'],
          ['Призначити клієнта', 'Призначити клієнта партнеру', 'Призначити'],
        ] as const) {
          const button = page.getByRole('button', { name: opener, exact: true });
          await button.click();
          const dialog = page.getByRole('dialog', { name: new RegExp(title) });
          await expect(dialog).toBeVisible();
          await dialog.getByRole('button', { name: submit, exact: true }).click();
          await expect(dialog.getByRole('alert').first()).toBeVisible();
          await expectClean(page, `${title} dialog at ${width}`);
          await expectNoSidewaysScroll(page, `${title} dialog at ${width}`);
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();
          await expect(button, `focus returns to "${opener}"`).toBeFocused();
        }
      } finally {
        await page.context().close();
      }
    });
  }
});
