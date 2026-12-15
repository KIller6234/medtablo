// R1.4f + R1.4g: the PRODUCTION builds of both SPAs behind one origin with the zone policies of
// `cspFor()` (e2e/support/csp-proxy.ts, a stand-in for nginx). Part 1: not a single
// `securitypolicyviolation` while signing in and walking through the cabinet and the superadmin.
// Part 2: session isolation inside one origin (ADR 0027): cookie names, paths, SameSite, the sign-in
// link between the two, COOP and no redirect from the old `/admin/` cabinet address.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  expect,
  request,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { cspFor } from '../apps/server/src/security-headers.js';
import { base32Decode, totpCode, totpStep } from '../apps/server/src/platform/totp.js';
import { startCspProxy, type CspProxy } from './support/csp-proxy.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD, PLATFORM_KEY_SECRET } from './support/stack.js';

const root = path.resolve(import.meta.dirname, '..');
// Unique per run: a retried beforeAll must not meet the user of the previous attempt.
const OWNER_EMAIL = `csp-owner-${Date.now()}@platform.example`;
const OWNER_PASSWORD = 'e2e-csp-platform-password';

let proxy: CspProxy;
let totpSecret: string;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  proxy = await startCspProxy({
    apiUrl: process.env.E2E_API_URL!,
    cabinetOrigin: process.env.E2E_ADMIN_URL!,
    platformOrigin: process.env.E2E_SUPERADMIN_URL!,
  });
  const out = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'apps/server/src/platform-user-cli.ts',
      OWNER_EMAIL,
      'Власник CSP',
      'owner',
    ],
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
  totpSecret = secret;
});
test.afterAll(async () => {
  await proxy?.close();
});

/** Every CSP violation of the page, across navigations: the event listener and the console message. */
function watchViolations(page: Page): string[] {
  const found: string[] = [];
  void page.exposeFunction('__reportCsp', (v: string) => found.push(`event: ${v}`));
  void page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      const report = (window as unknown as { __reportCsp: (v: string) => void }).__reportCsp;
      report(
        `${e.violatedDirective} blocked=${e.blockedURI} source=${e.sourceFile}:${e.lineNumber} sample=${e.sample}`,
      );
    });
  });
  page.on('console', (m) => {
    if (/content security policy|refused to/i.test(m.text())) found.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    if (/content security policy/i.test(e.message)) found.push(`pageerror: ${e.message}`);
  });
  return found;
}

async function cabinetSignIn(page: Page): Promise<void> {
  await page.getByLabel('Логін').fill(ADMIN_LOGIN);
  await page.getByLabel('Пароль').fill(ADMIN_PASSWORD);
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Розклад' })).toBeVisible();
}

/** The server refuses a TOTP step it has already accepted, so every sign-in of this owner needs a fresh one. */
let lastTotpStep = -1;
async function freshTotpStep(): Promise<number> {
  while (totpStep(Date.now()) <= lastTotpStep) await new Promise((r) => setTimeout(r, 500));
  lastTotpStep = totpStep(Date.now());
  return lastTotpStep;
}

async function platformSignIn(page: Page): Promise<void> {
  await page.getByLabel('Email').fill(OWNER_EMAIL);
  await page.getByLabel('Пароль').fill(OWNER_PASSWORD);
  await page.getByLabel(/код/i).fill(totpCode(base32Decode(totpSecret), await freshTotpStep()));
  await loginGate();
  await page.getByRole('button', { name: 'Увійти' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Огляд' })).toBeVisible();
}

/** A cookie by name, as the browser would send it to the platform API (its path is the deepest). */
async function platformCookieOf(context: BrowserContext, name: string) {
  return (await context.cookies(`${proxy.origin}/api/platform/`)).find((c) => c.name === name);
}

test.describe('no CSP violations (R1.4f)', () => {
  test('cabinet: sign-in page and the tabs after sign-in', async ({ page }) => {
    const violations = watchViolations(page);
    await page.goto(proxy.cabinetUrl + 'login');
    await expect(page.getByLabel('Логін')).toBeVisible();
    await cabinetSignIn(page);

    // The pages that carry the most markup and dialogs: the schedule, the floors, the look.
    for (const name of ['Поверхи', 'Розклад', 'Вигляд']) {
      await page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    }
    await page.getByRole('navigation').getByRole('link', { name: 'Поверхи', exact: true }).click();
    await page.getByRole('button', { name: /Додати поверх/ }).click();
    await page.getByLabel('Номер поверху').fill('9');
    await page.getByLabel('Адреса укриття').fill('Підвал, корпус Б');
    await page.getByRole('button', { name: 'Скасувати' }).click();
    await expect(page.getByLabel('Номер поверху')).toHaveCount(0);

    expect(violations).toEqual([]);
  });

  test('superadmin: sign-in page and the sections after sign-in', async ({ page }) => {
    const violations = watchViolations(page);
    await page.goto(proxy.platformUrl);
    await expect(page.getByLabel('Email')).toBeVisible();
    await platformSignIn(page);
    const nav = page.getByRole('navigation', { name: 'Розділи' });
    for (const name of ['Клієнти', 'Продукти', 'Екрани', 'Android', 'Журнал']) {
      await nav.getByRole('link', { name }).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    }
    expect(violations).toEqual([]);
  });

  test('the spec itself notices a violation (a deliberately strict policy)', async ({ page }) => {
    const strict = await startCspProxy({
      apiUrl: process.env.E2E_API_URL!,
      cabinetOrigin: process.env.E2E_ADMIN_URL!,
      platformOrigin: process.env.E2E_SUPERADMIN_URL!,
      cspOverride: { superadmin: "default-src 'none'; script-src 'self'; style-src 'none'" },
    });
    try {
      const violations = watchViolations(page);
      await page.goto(strict.platformUrl);
      await expect.poll(() => violations.length).toBeGreaterThan(0);
    } finally {
      await strict.close();
    }
  });
});

test.describe('one origin, two sessions (R1.4g)', () => {
  test('both zones carry their policy, COOP and noindex; the platform API keeps its own CSP', async () => {
    const ctx = await request.newContext({ maxRedirects: 0 });
    try {
      for (const [url, zone] of [
        [proxy.cabinetUrl + 'login', 'cabinet'],
        [proxy.platformUrl, 'superadmin'],
      ] as const) {
        const res = await ctx.get(url);
        expect(res.status(), url).toBe(200);
        const h = res.headers();
        expect(h['content-security-policy']).toBe(cspFor(zone));
        expect(h['cross-origin-opener-policy']).toBe('same-origin');
        expect(h['x-robots-tag']).toMatch(/noindex/);
      }
      // The API answer of the real server: the superadmin policy on /api/platform, one header only.
      const api = await ctx.get(`${proxy.origin}/api/platform/auth/me`);
      expect(api.status()).toBe(401);
      expect(api.headers()['content-security-policy']).toBe(cspFor('superadmin'));
    } finally {
      await ctx.dispose();
    }
  });

  test('the old cabinet address /admin/ is the superadmin: no redirect to or from the cabinet', async ({
    page,
  }) => {
    const ctx = await request.newContext({ maxRedirects: 0 });
    try {
      for (const p of ['/admin/', '/admin/login', '/organization/', '/organization/login']) {
        const res = await ctx.get(proxy.origin + p);
        expect(res.status(), p).toBe(200);
        expect(res.headers()['location'], p).toBeUndefined();
      }
    } finally {
      await ctx.dispose();
    }
    await page.goto(`${proxy.origin}/admin/`);
    await expect(page).toHaveTitle('Вхід — МедТабло суперадмінка');
    expect(new URL(page.url()).pathname).toBe('/admin/');
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Логін')).toHaveCount(0);
  });

  test('cookies: names, paths, SameSite=Strict, and neither session opens the other API', async ({
    page,
    context,
  }) => {
    await page.goto(proxy.cabinetUrl + 'login');
    await cabinetSignIn(page);
    const cabinet = await platformCookieOf(context, 'medtablo_cabinet');
    expect(cabinet).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/api' });
    expect(await platformCookieOf(context, 'medtablo_platform')).toBeUndefined();

    // The cabinet cookie is sent to /api/platform/* (its path is the parent) and must change nothing.
    const asPlatform = await page.evaluate(async () => {
      const r = await fetch('/api/platform/auth/me', { credentials: 'include' });
      return r.status;
    });
    expect(asPlatform).toBe(401);

    // Same browser, now the platform session as well.
    await page.goto(proxy.platformUrl);
    await platformSignIn(page);
    const platform = await platformCookieOf(context, 'medtablo_platform');
    expect(platform).toMatchObject({
      httpOnly: true,
      sameSite: 'Strict',
      path: '/api/platform',
    });
    // The platform cookie does not reach the cabinet API (outside its path): the cabinet session
    // there is the cabinet cookie, and without it the API says 401.
    const cabinetWithoutItsCookie = await (async () => {
      const bare = await request.newContext({
        extraHTTPHeaders: { cookie: `medtablo_platform=${platform!.value}` },
      });
      try {
        return (await bare.get(`${proxy.origin}/api/auth/me`)).status();
      } finally {
        await bare.dispose();
      }
    })();
    expect(cabinetWithoutItsCookie).toBe(401);
    // Each API still answers its own session in this one browser.
    const both = await page.evaluate(async () => ({
      cabinet: (await fetch('/api/auth/me', { credentials: 'include' })).status,
      platform: (await fetch('/api/platform/auth/me', { credentials: 'include' })).status,
    }));
    expect(both).toEqual({ cabinet: 200, platform: 200 });

    // A cabinet token under the platform cookie name (and the reverse) opens nothing.
    const swap = async (ctx: APIRequestContext, p: string) =>
      (await ctx.get(proxy.origin + p)).status();
    const asPlatformName = await request.newContext({
      extraHTTPHeaders: { cookie: `medtablo_platform=${cabinet!.value}` },
    });
    const asCabinetName = await request.newContext({
      extraHTTPHeaders: { cookie: `medtablo_cabinet=${platform!.value}` },
    });
    try {
      expect(await swap(asPlatformName, '/api/platform/auth/me')).toBe(401);
      expect(await swap(asCabinetName, '/api/auth/me')).toBe(401);
    } finally {
      await asPlatformName.dispose();
      await asCabinetName.dispose();
    }
  });

  test('"Вхід для закладів" leads to the cabinet sign-in and no platform cookie travels with it', async ({
    page,
    context,
  }) => {
    // A canary in the platform cookie slot: the SPA gets a 401 for it and shows the sign-in page.
    await context.addCookies([
      {
        name: 'medtablo_platform',
        value: 'leak-canary',
        url: `${proxy.origin}/api/platform/`,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    const sent: { url: string; cookie: string | undefined }[] = [];
    page.on('request', (r) => {
      if (r.url().startsWith(`${proxy.origin}/organization/`)) {
        void r.allHeaders().then((h) => sent.push({ url: r.url(), cookie: h['cookie'] }));
      }
    });
    await page.goto(proxy.platformUrl);
    await expect(page.getByLabel('Email')).toBeVisible();
    await page.getByRole('link', { name: 'Вхід для закладів' }).click();
    await expect(page).toHaveURL(proxy.cabinetUrl + 'login');
    await expect(page.getByLabel('Логін')).toBeVisible();
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    for (const r of sent) expect(r.cookie ?? '', r.url).not.toContain('leak-canary');
    // And the canary does not make the cabinet API think anyone is signed in.
    expect(await page.evaluate(async () => (await fetch('/api/auth/me')).status)).toBe(401);
  });
});
