// Tasks 6.5 / 8.2: while the browser blocks sound the board shows «Натисніть будь-де…» and the
// alert banner still appears; the first click unlocks WebAudio and hides the mark. With autoplay
// allowed (an Android WebView with mediaPlaybackRequiresUserGesture=false) there is no mark.
// The API is mocked in the browser; only the player dev server of the harness is used.
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';

const TOKEN = `st_${'a'.repeat(43)}`;
const MARK = 'Натисніть будь-де, щоб увімкнути звук';

const alert = (level: 'none' | 'red') => ({
  level,
  since: level === 'none' ? null : new Date().toISOString(),
  source: 'api',
  data: true,
  oblast: 10,
  map: null,
  clearedAt: null,
  siren: true,
  showMap: false,
});
const state = (level: 'none' | 'red') => ({
  serverTime: new Date().toISOString(),
  organization: { name: 'Лікарня', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert: alert(level),
});

async function open(page: Page) {
  const net = { level: 'none' as 'none' | 'red', etag: 1 };
  await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    if (url.includes('/state'))
      return route.fulfill({ json: state(net.level), headers: { etag: `W/"${net.etag}"` } });
    if (url.includes('pair/status'))
      return route.fulfill({
        json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
      });
    return route.fulfill({ json: { serverTime: new Date().toISOString() } });
  });
  await page.goto(process.env.E2E_PLAYER_URL!);
  await expect(page.locator('.board')).toBeVisible();
  return net;
}

/** A live alert start: the state read after `net.level` changes (the 30 s poll is too slow; reload the state via online event). */
async function startAlert(page: Page, net: { level: 'none' | 'red'; etag: number }) {
  net.level = 'red';
  net.etag++;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ').first()).toBeVisible({
    timeout: 15_000,
  });
}

test('sound locked: the mark shows (also over the alert banner), the first click unlocks and hides it', async ({
  page,
}) => {
  const net = await open(page);
  await expect(page.getByText(MARK)).toBeVisible();
  await startAlert(page, net);
  await expect(page.getByText(MARK)).toBeVisible(); // the banner is there even without sound
  await page.mouse.click(200, 200);
  await expect(page.getByText(MARK)).toBeHidden();
  await expect(page.getByText('ЧЕРВОНИЙ РІВЕНЬ НЕБЕЗПЕКИ').first()).toBeVisible();
});

test('autoplay allowed (WebView): no mark, the banner appears', async () => {
  const browser: Browser = await chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const page = await (await browser.newContext({ locale: 'uk-UA' })).newPage();
    const net = await open(page);
    await expect(page.getByText(MARK)).toBeHidden();
    await startAlert(page, net);
    await expect(page.getByText(MARK)).toBeHidden();
  } finally {
    await browser.close();
  }
});
