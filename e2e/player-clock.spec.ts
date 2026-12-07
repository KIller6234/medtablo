// A.2: the header clock and the "today" column show Kyiv time of the SERVER instant, whatever the
// zone and the clock of the device (here: a TV in Los Angeles / Tokyo / UTC, 10 min fast). API mocked.
import { expect, test } from '@playwright/test';

// Wed 15 July 2026 21:30 UTC = Thu 16 July 00:30 in Kyiv (summer, UTC+3).
const SERVER_NOW = '2026-07-15T21:30:00.000Z';
const TOKEN = `st_${'a'.repeat(43)}`;
const state = () => ({
  serverTime: SERVER_NOW,
  organization: { name: 'Лікарня', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: Array.from({ length: 14 }, (_, i) => ({
    id: `d${i}`,
    floorNumber: 1,
    spec: `Спец${i}`,
    name: `Лікар Іваненко ${i}`,
    cabinet: String(100 + i),
    hours: ['08:00–14:00', '', '09:00–12:00', '', ''],
    note: '',
    isOff: false,
  })),
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  alert: {
    level: 'none',
    since: null,
    source: 'api',
    data: true,
    oblast: 10,
    map: null,
    clearedAt: null,
    siren: false,
    showMap: false,
  },
});

for (const timezoneId of ['America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
  test.describe(`device zone ${timezoneId}`, () => {
    test.use({ timezoneId });
    test('shows Kyiv time/date/today of the server instant on a 10-minute-fast device', async ({
      page,
    }) => {
      await page.clock.install({ time: new Date(Date.parse(SERVER_NOW) + 10 * 60_000) });
      await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
      await page.route('**/api/**', (route) => {
        const url = route.request().url();
        if (url.includes('/state'))
          return route.fulfill({ json: state(), headers: { etag: 'W/"1"' } });
        if (url.includes('pair/status'))
          return route.fulfill({
            json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
          });
        return route.fulfill({ json: { serverTime: SERVER_NOW } });
      });
      await page.goto(process.env.E2E_PLAYER_URL!);
      await expect(page.locator('.board')).toBeVisible();
      await expect(page.locator('.clock-time')).toHaveText('00:30');
      await expect(page.locator('.clock-date')).toContainText('четвер, 16 липня');
      await expect(page.getByRole('columnheader', { name: 'Чт' })).toHaveAttribute(
        'aria-current',
        'date',
      );
    });
  });
}

test.describe('a TV with a wrong date', () => {
  test.use({ timezoneId: 'UTC' });
  test('3 days ahead: still Kyiv time of the server instant', async ({ page }) => {
    const DAY = 86_400_000;
    await page.clock.install({ time: new Date(Date.parse(SERVER_NOW) + 3 * DAY) });
    await page.addInitScript((t) => localStorage.setItem('medtablo.screenToken', t), TOKEN);
    await page.route('**/api/**', (route) => {
      const url = route.request().url();
      if (url.includes('/state'))
        return route.fulfill({ json: state(), headers: { etag: 'W/"1"' } });
      if (url.includes('pair/status'))
        return route.fulfill({
          json: { status: 'paired', screen: { id: 's', name: 'x', floorId: null } },
        });
      return route.fulfill({ json: { serverTime: SERVER_NOW } });
    });
    await page.goto(process.env.E2E_PLAYER_URL!);
    await expect(page.locator('.clock-time')).toHaveText('00:30');
    await expect(page.locator('.clock-date')).toContainText('четвер, 16 липня');
  });
});
