// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteStepUp } from '../../api/stepUp.js';
import { AuthProvider } from '../../app/AuthProvider.js';
import { StepUpProvider } from '../stepup/StepUpProvider.js';
import { errBody, json, makeUser, mockApi } from '../../test/helpers.js';
import { ClientsPage } from './ClientsPage.js';
import { card, list, options } from './fixtures.js';

const IMPERSONATE = 'POST /api/platform/clients/c1/impersonate';
const URL_OK = '/organization/impersonate#ticket=tk_123';

type Routes = Parameters<typeof mockApi>[0];
/** What the server says about the step-up of the session (ADR 0038). */
let fresh = true;
function routes(me: unknown, extra: Routes = {}): Routes {
  return {
    'GET /api/platform/auth/me': () =>
      json(200, {
        user: me,
        stepUpUntil: fresh ? new Date(Date.now() + 300_000).toISOString() : null,
      }),
    'GET /api/platform/clients/options': () => json(200, options),
    'GET /api/platform/clients?': () => json(200, list),
    'GET /api/platform/clients/c1': () => json(200, card),
    'GET /api/platform/clients/c1/history?page=1': () =>
      json(200, { total: 0, page: 1, pageSize: 50, items: [] }),
    ...extra,
  };
}
const may = { ...makeUser('manager'), canImpersonate: true };
const mayNot = { ...makeUser('manager'), canImpersonate: false };

const renderPage = () =>
  render(
    <AuthProvider>
      <ClientsPage />
    </AuthProvider>,
  );

interface FakeTab {
  opener: unknown;
  location: { href: string };
  close: ReturnType<typeof vi.fn>;
}
let open: ReturnType<typeof vi.fn>;
let tab: FakeTab;
beforeEach(() => {
  window.location.hash = '#/clients';
  tab = { opener: 'window', location: { href: 'about:blank' }, close: vi.fn() };
  open = vi.fn(() => tab);
  vi.stubGlobal('open', open);
  // A fresh step-up (ADR 0038): the tab can be opened on the click, before the answer.
  fresh = true;
});
afterEach(() => {
  noteStepUp(null);
  vi.unstubAllGlobals();
});

const listButton = () => screen.findByRole('button', { name: 'Увійти в кабінет: Поліклініка № 1' });

describe('visibility of the button', () => {
  it('shows it in the list and in the card to a user who may', async () => {
    mockApi(routes(may));
    renderPage();
    expect(await listButton()).toBeTruthy();
    window.location.hash = '#/clients/c1';
    expect(await screen.findByRole('button', { name: 'Увійти в кабінет' })).toBeTruthy();
  });

  it('hides it from a user who may not', async () => {
    mockApi(routes(mayNot));
    renderPage();
    await screen.findByRole('link', { name: 'Поліклініка № 1' });
    expect(screen.queryByRole('button', { name: /Увійти в кабінет/ })).toBeNull();
    window.location.hash = '#/clients/c1';
    await screen.findByRole('heading', { name: 'Поліклініка № 1' });
    await screen.findByRole('heading', { name: 'Доступи' });
    expect(screen.queryByRole('button', { name: /Увійти в кабінет/ })).toBeNull();
  });

  it('shows it to the platform owner even when the flag is absent', async () => {
    mockApi(routes({ ...makeUser('owner') }));
    renderPage();
    expect(await listButton()).toBeTruthy();
  });

  it('hides it when the server says nothing about the right and the role is a manager', async () => {
    mockApi(routes(makeUser('manager')));
    renderPage();
    await screen.findByRole('link', { name: 'Поліклініка № 1' });
    expect(screen.queryByRole('button', { name: /Увійти в кабінет/ })).toBeNull();
  });
});

describe('the dialog', () => {
  it('demands a reason and sends nothing without it', async () => {
    const fetchMock = mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: URL_OK }) }));
    renderPage();
    await userEvent.click(await listButton());
    const dialog = screen.getByRole('dialog', { hidden: true });
    expect(within(dialog).getByRole('heading').textContent).toBe('Увійти в кабінет клієнта');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Увійти в кабінет' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Вкажіть причину');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });

  it('sends the reason and opens the cabinet in a new tab without opener', async () => {
    const fetchMock = mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: URL_OK }) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'розбір звернення №42');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    expect(await screen.findByText(/Кабінет відкрито в новій вкладці/)).toBeTruthy();
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(post[0]).toBe('/api/platform/clients/c1/impersonate');
    expect(JSON.parse(String(post[1]!.body))).toEqual({ reason: 'розбір звернення №42' });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe(URL_OK);
    expect(tab.close).not.toHaveBeenCalled();
  });

  it('opens the blank tab synchronously on the click, before the answer arrives', async () => {
    let answer: (r: Response) => void = () => undefined;
    mockApi(
      routes(may, {
        [IMPERSONATE]: () => new Promise<Response>((resolve) => (answer = resolve)),
      }),
    );
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.location.href).toBe('about:blank');
    expect(screen.queryByText(/Кабінет відкрито/)).toBeNull();
    answer(json(200, { url: URL_OK }));
    expect(await screen.findByText(/Кабінет відкрито в новій вкладці/)).toBeTruthy();
    expect(tab.location.href).toBe(URL_OK);
  });

  it('accepts an absolute cabinet url on this origin', async () => {
    const abs = `${window.location.origin}/organization/impersonate#ticket=tk_123`;
    mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: abs }) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    expect(await screen.findByText(/Кабінет відкрито в новій вкладці/)).toBeTruthy();
    expect(tab.location.href).toBe(abs);
  });

  it('closes the blank tab when the request fails', async () => {
    mockApi(routes(may, { [IMPERSONATE]: () => json(409, errBody('no_owner', 'raw')) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    await screen.findByRole('alert');
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(tab.location.href).toBe('about:blank');
  });

  it('when the browser blocks the window: no "opened" message, a link with the one-time url', async () => {
    open.mockReturnValue(null);
    mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: URL_OK }) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    const link = await screen.findByRole('link', { name: 'Відкрити кабінет' });
    expect(link.getAttribute('href')).toBe(URL_OK);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(screen.queryByText(/Кабінет відкрито в новій вкладці/)).toBeNull();
    expect(screen.getByRole('dialog', { hidden: true })).toBeTruthy();
  });

  it.each([
    ['javascript:alert(1)'],
    ['https:evil.com/organization/impersonate#ticket=x'],
    ['//evil.example/organization/impersonate#ticket=tk_1'],
    ['https://user:pw@app.example.org/organization/impersonate#ticket=tk_1'],
    ['https://app.example.org/other#ticket=tk_1'],
    ['https://app.example.org/organization/impersonate#ticket=tk_1&x=1'],
    ['https://app.example.org/organization/impersonate?ticket=tk_1'],
    ['https://app.example.org/organization/impersonate?a=1#ticket=tk_1'],
    ['https://app.example.org/organization/impersonate#ticket=tk_1#x'],
    ['https://app.example.org/organization/impersonate#other=tk_1'],
    ['ftp://app.example.org/organization/impersonate#ticket=tk_1'],
    ['/organization/impersonate'],
  ])('refuses %s', async (bad) => {
    mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: bad }) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Щось пішло не так. Спробуйте ще раз.',
    );
    expect(tab.location.href).toBe('about:blank');
    expect(tab.close).toHaveBeenCalled();
  });

  it('refuses a url that is not the cabinet ticket page', async () => {
    mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: 'https://evil.example/steal' }) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Щось пішло не так. Спробуйте ще раз.',
    );
    expect(tab.location.href).toBe('about:blank');
    expect(tab.close).toHaveBeenCalled();
  });

  it.each([
    [403, 'impersonation_not_allowed', 'У вас немає права входити в кабінети клієнтів.'],
    [
      409,
      'no_owner',
      'У клієнта немає власника кабінету. Призначте власника в картці клієнта й повторіть.',
    ],
  ])('explains %i %s and stays open', async (status, code, text) => {
    mockApi(routes(may, { [IMPERSONATE]: () => json(status, errBody(code, 'raw')) }));
    renderPage();
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(text);
    expect(screen.getByRole('dialog', { hidden: true })).toBeTruthy();
    expect(tab.close).toHaveBeenCalled();
  });

  it('closes on cancel and puts the focus back on the button', async () => {
    mockApi(routes(may));
    renderPage();
    const button = await listButton();
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('works from the card too', async () => {
    mockApi(routes(may, { [IMPERSONATE]: () => json(200, { url: URL_OK }) }));
    window.location.hash = '#/clients/c1';
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Увійти в кабінет' }));
    await userEvent.type(screen.getByLabelText(/Причина/), 'тест');
    await userEvent.click(
      within(screen.getByRole('dialog', { hidden: true })).getByRole('button', {
        name: 'Увійти в кабінет',
      }),
    );
    expect(await screen.findByText(/Кабінет відкрито в новій вкладці/)).toBeTruthy();
    expect(tab.location.href).toBe(URL_OK);
  });
});

describe('without a fresh step-up', () => {
  it('asks for the code first, then opens the tab and sends the same reason again', async () => {
    fresh = false;
    let asked = 0;
    const fetchMock = mockApi(
      routes(may, {
        [IMPERSONATE]: () => {
          asked += 1;
          return asked === 1
            ? json(403, errBody('step_up_required', 'raw'))
            : json(200, { url: URL_OK });
        },
        'POST /api/platform/auth/step-up': () =>
          json(200, { until: new Date(Date.now() + 300_000).toISOString() }),
      }),
    );
    render(
      <AuthProvider>
        <StepUpProvider>
          <ClientsPage />
        </StepUpProvider>
      </AuthProvider>,
    );
    await userEvent.click(await listButton());
    await userEvent.type(screen.getByLabelText(/Причина/), 'розбір звернення №42');
    await userEvent.click(screen.getByRole('button', { name: 'Увійти в кабінет' }));
    // No blank tab while the code is asked for: it would take the focus from the dialog.
    const code = await screen.findByLabelText('Код із застосунку');
    expect(open).not.toHaveBeenCalled();
    await userEvent.type(code, '123456{Enter}');
    expect(await screen.findByText(/Кабінет відкрито в новій вкладці/)).toBeTruthy();
    expect(open).toHaveBeenCalledTimes(1);
    expect(tab.location.href).toBe(URL_OK);
    const posts = fetchMock.mock.calls.filter(
      ([url, init]) => init?.method === 'POST' && String(url).endsWith('/impersonate'),
    );
    expect(posts.map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
      { reason: 'розбір звернення №42' },
      { reason: 'розбір звернення №42' },
    ]);
  });
});
