import {
  expect,
  request,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import argon2 from 'argon2';
import { createPrisma } from '../apps/server/src/db.js';
import { DEMO_ORG_ID } from '../apps/server/src/seed.js';
import { loginGate } from './support/login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './support/stack.js';

// Task 4.3b, independent check (test-engineer): the failure paths of the translation editor against
// the real server: a real 409 between two admins, a real 429, a real 413, and the leave guard on
// browser back and page reload.
test.use({ trace: 'off' });

const adminUrl = () => process.env.E2E_ADMIN_URL!;
const cabinetUrl = () => process.env.E2E_CABINET_URL!;
const db = () => createPrisma(process.env.E2E_DATABASE_URL!);
const CODE = 'it';
const SECOND = 'e2e-second-admin';
const PASSWORD = 'e2e-Second-Password-12345';
type State = Awaited<ReturnType<Awaited<ReturnType<typeof request.newContext>>['storageState']>>;
// Signed in once per user through the API: the login route allows 10 attempts a minute per IP and
// the specs that follow log in through the form.
const states: Record<'admin' | 'second', State | undefined> = {
  admin: undefined,
  second: undefined,
};

async function signIn(login: string, password: string): Promise<State> {
  const api = await request.newContext({ baseURL: adminUrl() });
  try {
    await loginGate();
    const res = await api.post('/api/auth/login', { data: { login, password } });
    expect(res.status()).toBe(200);
    return await api.storageState();
  } finally {
    await api.dispose();
  }
}

async function clean(d: ReturnType<typeof db>) {
  await d.doctor.deleteMany({ where: { organizationId: DEMO_ORG_ID } });
  await d.language.deleteMany({ where: { organizationId: DEMO_ORG_ID, code: CODE } });
  await d.user.deleteMany({ where: { login: SECOND } });
}

test.beforeAll(async () => {
  const d = db();
  try {
    await clean(d);
    const floor = await d.floor.findFirstOrThrow({
      where: { organizationId: DEMO_ORG_ID, number: 1 },
    });
    await d.doctor.createMany({
      data: ['Іваненко Марія', 'Петренко Олег', 'Сидоренко Ганна'].map((name, i) => ({
        organizationId: DEMO_ORG_ID,
        floorId: floor.id,
        spec: 'Терапевт',
        name,
        cabinet: String(101 + i),
        hours: ['08:00–14:00', '', '', '', ''],
        sortOrder: i,
      })),
    });
    await d.language.create({
      data: { organizationId: DEMO_ORG_ID, code: CODE, name: 'Italiano', strings: {} },
    });
    await d.user.create({
      data: {
        organizationId: DEMO_ORG_ID,
        login: SECOND,
        name: 'second',
        role: 'admin',
        passwordHash: await argon2.hash(PASSWORD),
      },
    });
  } finally {
    await d.$disconnect();
  }
  states.admin = await signIn(ADMIN_LOGIN, ADMIN_PASSWORD);
  states.second = await signIn(SECOND, PASSWORD);
});

test.afterAll(async () => {
  const d = db();
  try {
    await clean(d);
  } finally {
    await d.$disconnect();
  }
});

async function home(page: Page) {
  await page.goto(cabinetUrl());
  await expect(page.getByRole('link', { name: 'Мови' })).toBeVisible();
}

async function openDoctors(page: Page) {
  await page.goto(`${cabinetUrl()}#/languages/${CODE}`);
  await page.getByRole('tab', { name: 'Лікарі' }).click();
  await expect(page.getByRole('table', { name: /Переклади лікарів/ })).toBeVisible();
}

const nameOf = (page: Page, who: string) =>
  page.getByRole('textbox', { name: new RegExp(`^ПІБ ${who}`) });
const problem = (page: Page) => page.locator('[role="alert"][data-problem]');
const opened: BrowserContext[] = [];
async function newPage(browser: Browser, who: 'admin' | 'second'): Promise<Page> {
  const ctx = await browser.newContext({ locale: 'uk-UA', storageState: states[who]! });
  opened.push(ctx);
  return ctx.newPage();
}
test.afterEach(async () => {
  await Promise.all(opened.splice(0).map((c) => c.close()));
});

test('a real 409 between two admins: both see the conflict, "reload" keeps the drafts, then saves', async ({
  browser,
}) => {
  const a = await newPage(browser, 'admin');
  const b = await newPage(browser, 'second');
  try {
    await openDoctors(a);
    await openDoctors(b);
    await nameOf(a, 'Іваненко').fill('Ivanenko A');
    await nameOf(b, 'Іваненко').fill('Ivanenko B');
    await nameOf(b, 'Петренко').fill('Petrenko B');

    // A third writer holds the row: both Serializable saves wait for it, then fail with 40001.
    const d = db();
    try {
      const doctor = await d.doctor.findFirstOrThrow({
        where: { organizationId: DEMO_ORG_ID, name: 'Іваненко Марія' },
      });
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const locker = d.$transaction(
        async (tx) => {
          await tx.$executeRaw`UPDATE "Doctor" SET "updatedAt" = now() WHERE id = ${doctor.id}`;
          await held;
        },
        { timeout: 30_000 },
      );
      const saves = Promise.all([
        a.waitForResponse(
          (r) => r.url().endsWith('/translations') && r.request().method() === 'PATCH',
        ),
        b.waitForResponse(
          (r) => r.url().endsWith('/translations') && r.request().method() === 'PATCH',
        ),
      ]);
      await a.getByRole('button', { name: 'Зберегти (змін: 1)' }).click();
      await b.getByRole('button', { name: 'Зберегти (змін: 2)' }).click();
      await a.waitForTimeout(1_000); // both transactions are now waiting for the lock
      release();
      await locker;
      const [ra, rb] = await saves;
      expect([ra.status(), rb.status()]).toEqual([409, 409]);
    } finally {
      await d.$disconnect();
    }

    for (const p of [a, b]) {
      await expect(problem(p)).toHaveAttribute('data-problem', 'conflict');
      await expect(problem(p)).toContainText('Дані змінив інший користувач');
    }
    // B reloads: its drafts survive, then it saves.
    await b.getByRole('button', { name: 'Оновити дані' }).click();
    await expect(b.getByText(/Ваші зміни лишилися в чернетці/).first()).toBeVisible();
    await expect(nameOf(b, 'Іваненко')).toHaveValue('Ivanenko B');
    await expect(nameOf(b, 'Петренко')).toHaveValue('Petrenko B');
    await b.getByRole('button', { name: 'Зберегти (змін: 2)' }).click();
    await expect(b.getByText(/Змінено лікарів: 2/).first()).toBeVisible();
    // A reloads: B's value is now on the server, A's own draft still wins in the field.
    await a.getByRole('button', { name: 'Оновити дані' }).click();
    await expect(a.getByText(/Ваші зміни лишилися в чернетці/).first()).toBeVisible();
    await expect(nameOf(a, 'Іваненко')).toHaveValue('Ivanenko A');
    // A draft equal to the new server value is not a change any more.
    await nameOf(a, 'Петренко').fill('Petrenko B');
    await expect(a.getByRole('button', { name: 'Зберегти (змін: 1)' })).toBeVisible();
  } finally {
    await a.context().close();
    await b.context().close();
  }
});

test('a real 429 keeps the session and the draft and says how long to wait', async ({
  browser,
}) => {
  const page = await newPage(browser, 'second'); // own user = own rate-limit bucket
  try {
    await openDoctors(page);
    await nameOf(page, 'Сидоренко').fill('Sydorenko');
    // Use up the write budget of this user (60 writes per minute).
    const statuses = await page.evaluate(async (code) => {
      const out: number[] = [];
      for (let i = 0; i < 61; i++) {
        const r = await fetch(`/api/languages/${code}`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        out.push(r.status);
      }
      return out;
    }, CODE);
    expect(statuses).toContain(429);
    await page.getByRole('button', { name: 'Зберегти (змін: 1)' }).click();
    await expect(problem(page)).toHaveAttribute('data-problem', 'rateLimited');
    await expect(problem(page)).toContainText(/повторіть через \d+ с/);
    await expect(page.getByLabel('Пароль')).toHaveCount(0);
    await expect(nameOf(page, 'Сидоренко')).toHaveValue('Sydorenko');
    // Reads still work and the session is alive after a reload (drafts are gone by design).
    page.on('dialog', (d) => void d.accept());
    await page.reload();
    await expect(page.getByRole('link', { name: 'Мови' })).toBeVisible();
    await expect(page.getByLabel('Пароль')).toHaveCount(0);
  } finally {
    await page.context().close();
  }
});

test('a real 413 from the server says "save in parts" and keeps the draft', async ({ browser }) => {
  const page = await newPage(browser, 'admin');
  await openDoctors(page);
  await nameOf(page, 'Сидоренко').fill('Sydorenko 413');
  // The body is inflated past the 4 MB route limit on its way out and sent straight to the API
  // server (the Vite dev proxy turns an early-closed 413 into a 502); the answer is the server's own.
  await page.route('**/translations', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    const body = { ...route.request().postDataJSON(), pad: 'x'.repeat(5 * 1024 * 1024) };
    const send = () =>
      route.fetch({
        url: `${process.env.E2E_API_URL!}${new URL(route.request().url()).pathname}`,
        headers: { ...route.request().headers(), origin: adminUrl() },
        postData: JSON.stringify(body),
      });
    // The server answers an over-limit body with 413 and closes the socket without reading the rest
    // (same before and after task 4.3x). A client still writing the 5 MB body can lose that race and
    // see EPIPE / ECONNRESET instead of the answer, more often on a loaded machine. That is the
    // server refusing early, not a different contract, so only the race is retried; the answer we
    // finally get must be the server's own 413, and a reset on every attempt still fails the test.
    let response: Awaited<ReturnType<typeof send>> | undefined;
    let lastError: unknown;
    for (let attempt = 0; attempt < 8 && !response; attempt += 1) {
      try {
        response = await send();
      } catch (err) {
        if (!/EPIPE|ECONNRESET|socket hang up/.test(String(err))) throw err;
        lastError = err;
      }
    }
    if (!response) throw new Error(`no 413 in 8 attempts, last: ${String(lastError)}`);
    expect(response.status()).toBe(413);
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Зберегти (змін: 1)' }).click();
  await expect(problem(page)).toHaveAttribute('data-problem', 'tooLarge');
  await expect(problem(page)).toContainText('Збережіть їх частинами');
  await expect(nameOf(page, 'Сидоренко')).toHaveValue('Sydorenko 413');
  await expect(page.getByRole('button', { name: 'Зберегти (змін: 1)' })).toBeVisible();
});

test('leave guard: browser back asks and "stay" keeps the URL and draft; reload asks only when dirty', async ({
  browser,
}) => {
  const page = await newPage(browser, 'admin');
  const dialogs: string[] = [];
  page.on('dialog', (d) => {
    dialogs.push(d.type());
    void d.dismiss();
  });
  await home(page);
  await page.getByRole('link', { name: 'Мови' }).click();
  await page
    .locator(`li[data-code="${CODE}"]`)
    .getByRole('link', { name: /Редагувати/ })
    .click();
  const field = page.locator('input[data-key="cab"]');
  await field.fill('Studio');

  await page.goBack();
  const guard = page.getByRole('alertdialog', { name: 'Є незбережені зміни' });
  await expect(guard).toBeVisible();
  await guard.getByRole('button', { name: 'Залишитись' }).click();
  await expect(page).toHaveURL(new RegExp(`#/languages/${CODE}$`));
  await expect(field).toHaveValue('Studio');

  // Reload with a draft: the browser's own "leave site?" prompt (dismissed = stay).
  await page.reload({ timeout: 3_000 }).catch(() => {});
  expect(dialogs).toEqual(['beforeunload']);
  await expect(field).toHaveValue('Studio');

  // No draft: no prompt (the page's beforeunload handler does not cancel the unload).
  await field.fill('');
  await expect(page.getByRole('button', { name: /^Зберегти \(змін/ })).toHaveCount(0);
  const cancelled = await page.evaluate(
    () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  );
  expect(cancelled).toBe(false);
  expect(dialogs).toEqual(['beforeunload']);
});
