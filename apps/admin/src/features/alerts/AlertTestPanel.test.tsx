// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AlertStatusView } from '@medtablo/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { AlertTestPanel } from './AlertTestPanel.js';

let status: AlertStatusView;
let posts: unknown[];
let failPost: (() => Response) | null;

const base: AlertStatusView = {
  status: 'ok',
  hasData: true,
  consecutiveErrors: 0,
  unknownRegions: 0,
  ignoredTypes: {},
  lastError: null,
  lastSuccessAt: null,
  nextAttemptAt: null,
  level: 'none',
  source: 'api',
  testActiveUntil: null,
  testLevel: null,
};

beforeEach(() => {
  status = base;
  posts = [];
  failPost = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (url === '/api/settings/alerts/status') return json(200, status);
      if (url === '/api/settings/alerts/test' && method === 'POST') {
        const body = JSON.parse(init!.body as string) as { mode: string };
        posts.push(body);
        if (failPost) return failPost();
        if (body.mode === 'off') {
          status = {
            ...status,
            testActiveUntil: null,
            testLevel: null,
            level: 'none',
            source: 'api',
          };
        } else {
          status = {
            ...status,
            testLevel: body.mode as 'yellow' | 'red',
            testActiveUntil: new Date(Date.now() + 600_000).toISOString(),
            level: body.mode as 'yellow' | 'red',
            source: 'test',
          };
        }
        return json(200, {
          level: status.level,
          source: status.source,
          testActiveUntil: status.testActiveUntil,
        });
      }
      throw new Error(`Unmocked ${method} ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('AlertTestPanel', () => {
  it('a limited editor cannot start a test but can end a running one (КК-6)', async () => {
    status = {
      ...base,
      testStartAllowed: false,
      testLevel: 'red',
      level: 'red',
      source: 'test',
      testActiveUntil: new Date(Date.now() + 600_000).toISOString(),
    };
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    await screen.findByText(/доступ обмежений філіями/);
    for (const name of ['Тест жовтий', 'Тест червоний'])
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Відбій' }));
    await waitFor(() => expect(posts).toEqual([{ mode: 'off' }]));
  });

  it('asks for a confirmation that names all boards before it starts a test', async () => {
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    await screen.findByText('Тест не запущено.');
    await user.click(screen.getByRole('button', { name: 'Тест червоний' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/Усі табло закладу покажуть/);
    expect(dialog.textContent).toMatch(/червоний рівень/);
    expect(dialog.textContent).toMatch(/сирена/);
    expect(posts).toEqual([]); // nothing sent yet
    await user.click(within(dialog).getByRole('button', { name: 'Запустити тест' }));
    await waitFor(() => expect(posts).toEqual([{ mode: 'red' }]));
    expect(
      await screen.findByText(/Іде тест: червоний рівень\. Залишилось: (9|10):\d\d/),
    ).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await screen.findByText('Тест червоного рівня запущено на всіх табло.')).toBeTruthy();
  });

  it('cancel sends nothing', async () => {
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    await screen.findByText('Тест не запущено.');
    await user.click(screen.getByRole('button', { name: 'Тест жовтий' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Скасувати' }),
    );
    expect(posts).toEqual([]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('«Відбій» stops a running test at once (no confirmation) and is off when none runs', async () => {
    status = {
      ...base,
      level: 'yellow',
      source: 'test',
      testLevel: 'yellow',
      testActiveUntil: new Date(Date.now() + 300_000).toISOString(),
    };
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    await screen.findByText(/Іде тест: жовтий рівень/);
    await user.click(screen.getByRole('button', { name: 'Відбій' }));
    await waitFor(() => expect(posts).toEqual([{ mode: 'off' }]));
    expect(await screen.findByText('Тест не запущено.')).toBeTruthy();
    // Not `disabled`: the button just pressed keeps the focus, and does nothing while idle.
    const off = screen.getByRole('button', { name: 'Відбій' }) as HTMLButtonElement;
    expect(off.getAttribute('aria-disabled')).toBe('true');
    expect(off.disabled).toBe(false);
    expect(document.activeElement).toBe(off);
    await user.click(off);
    expect(posts).toEqual([{ mode: 'off' }]);
  });

  it('when the deadline passes the panel says so once and does not hammer the server', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const t0 = Date.now();
      status = {
        ...base,
        level: 'red',
        source: 'test',
        testLevel: 'red',
        serverTime: new Date(t0).toISOString(),
        testActiveUntil: new Date(t0 + 3000).toISOString(),
      };
      render(<AlertTestPanel canEdit />);
      await screen.findByText(/Іде тест: червоний рівень/);
      const calls = () =>
        (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(
          (c) => c[0] === '/api/settings/alerts/status',
        ).length;
      await act(() => vi.advanceTimersByTimeAsync(4000));
      expect(await screen.findByText('Тест не запущено.')).toBeTruthy();
      expect(screen.getAllByText('Тест завершився сам.')).toHaveLength(1);
      const before = calls();
      await act(() => vi.advanceTimersByTimeAsync(4000));
      expect(calls() - before).toBeLessThanOrEqual(1); // at most one refresh per 5 s
      expect(screen.getAllByText('Тест завершився сам.')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it('a PC clock that is ahead of the server does not end the test at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const serverNow = Date.now() - 5 * 60_000; // this browser is 5 minutes ahead
      status = {
        ...base,
        level: 'yellow',
        source: 'test',
        testLevel: 'yellow',
        serverTime: new Date(serverNow).toISOString(),
        testActiveUntil: new Date(serverNow + 120_000).toISOString(),
      };
      render(<AlertTestPanel canEdit />);
      expect(
        await screen.findByText(/Іде тест: жовтий рівень\. Залишилось: [12]:\d\d/),
      ).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.queryByText('Тест завершився сам.')).toBeNull();
      expect(screen.getByText(/Залишилось: 1:5\d/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it('a test armed under a real alert of the same level is shown as armed, «Відбій» stays available', async () => {
    status = {
      ...base,
      level: 'red',
      source: 'api',
      testLevel: 'red',
      testActiveUntil: new Date(Date.now() + 300_000).toISOString(),
    };
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    expect(
      await screen.findByText(/Тест заплановано, але зараз перекритий справжньою тривогою/),
    ).toBeTruthy();
    const off = screen.getByRole('button', { name: 'Відбій' }) as HTMLButtonElement;
    expect(off.disabled).toBe(false);
    await user.click(off);
    await waitFor(() => expect(posts).toEqual([{ mode: 'off' }]));
    expect(await screen.findByText('Тест не запущено.')).toBeTruthy();
  });

  it('the confirmation warns when a real alert is running', async () => {
    status = { ...base, level: 'yellow', source: 'api' };
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    await screen.findByText('Тест не запущено.');
    await user.click(screen.getByRole('button', { name: 'Тест червоний' }));
    const dialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(dialog.textContent).toMatch(/Зараз триває справжня тривога/));
  });

  it('a real alert is not shown as a test', async () => {
    status = { ...base, level: 'red', source: 'api' };
    render(<AlertTestPanel canEdit />);
    expect(await screen.findByText('Тест не запущено.')).toBeTruthy();
  });

  it('shows the server error inside the dialog (rate limit) and keeps the dialog open', async () => {
    failPost = () =>
      json(429, errBody('test_rate_limit', 'Забагато перемикань. Зачекайте хвилину'));
    const user = userEvent.setup();
    render(<AlertTestPanel canEdit />);
    await screen.findByText('Тест не запущено.');
    await user.click(screen.getByRole('button', { name: 'Тест жовтий' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Запустити тест' }));
    expect(await within(dialog).findByText(/Забагато перемикань/)).toBeTruthy();
  });

  it('other roles see the state but every control is locked', async () => {
    render(<AlertTestPanel canEdit={false} />);
    await screen.findByText('Тест не запущено.');
    for (const name of ['Тест жовтий', 'Тест червоний', 'Відбій']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, name).toBe(true);
    }
    expect(screen.getByRole('note').textContent).toMatch(/адміністратор і редактор/);
  });
});
