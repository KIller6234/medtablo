// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from '../../api/client.js';
import { ApiError } from '../../api/errors.js';
import { errBody, json } from '../../test/helpers.js';
import { StepUpProvider } from './StepUpProvider.js';

const ACTION = 'POST /api/platform/do-it';
const STEP_UP = 'POST /api/platform/auth/step-up';

type Handler = () => Response;
/** Route mock whose answers for one route come from a queue (the last one repeats). */
function queued(routes: Record<string, Handler[]>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const queue = routes[key];
    if (!queue) throw new Error(`Unmocked request: ${key}`);
    return (queue.length > 1 ? queue.shift()! : queue[0]!)();
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
const need = () => json(403, errBody('step_up_required', 'Підтвердіть дію кодом'));
const done = () => json(200, { ok: true });
const accepted = () => json(200, { until: new Date(Date.now() + 300_000).toISOString() });
const calls = (fn: ReturnType<typeof queued>, key: string) =>
  fn.mock.calls.filter(([url, init]) => `${init?.method ?? 'GET'} ${url}` === key);

function Starter({ onResult }: { onResult: (r: string) => void }) {
  return (
    <button
      type="button"
      onClick={() =>
        void request('POST', '/api/platform/do-it', { body: { reason: 'typed' } }).then(
          () => onResult('ok'),
          (e: unknown) => onResult(e instanceof ApiError ? `${e.code}: ${e.message}` : 'error'),
        )
      }
    >
      Do it
    </button>
  );
}

function setup(result = vi.fn()) {
  render(
    <StepUpProvider>
      <Starter onResult={result} />
    </StepUpProvider>,
  );
  return result;
}
const start = () => userEvent.click(screen.getByRole('button', { name: 'Do it' }));

afterEach(() => vi.unstubAllGlobals());

describe('the step-up dialog', () => {
  it('opens on step_up_required with the focus in a one-time-code field, then repeats the request', async () => {
    const fn = queued({ [ACTION]: [need, done], [STEP_UP]: [accepted] });
    const result = setup();
    await start();
    const dialog = await screen.findByRole('dialog', { name: 'Підтвердіть кодом із застосунку' });
    const field = within(dialog).getByLabelText('Код із застосунку');
    expect(field.getAttribute('autocomplete')).toBe('one-time-code');
    expect(field.getAttribute('inputmode')).toBe('numeric');
    expect(document.activeElement).toBe(field);
    await userEvent.type(field, '123456');
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(result).toHaveBeenCalledWith('ok'));
    expect(JSON.parse(String(calls(fn, STEP_UP)[0]![1]!.body))).toEqual({ code: '123456' });
    // The same request, with what was typed in the form that started it.
    expect(calls(fn, ACTION)).toHaveLength(2);
    expect(JSON.parse(String(calls(fn, ACTION)[1]![1]!.body))).toEqual({ reason: 'typed' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('accepts digits only and at most six', async () => {
    queued({ [ACTION]: [need], [STEP_UP]: [accepted] });
    setup();
    await start();
    const field = await screen.findByLabelText('Код із застосунку');
    await userEvent.type(field, '12ab34 5678');
    expect((field as HTMLInputElement).value).toBe('123456');
  });

  it('says that six digits are needed and sends nothing', async () => {
    const fn = queued({ [ACTION]: [need], [STEP_UP]: [accepted] });
    setup();
    await start();
    const field = await screen.findByLabelText('Код із застосунку');
    await userEvent.type(field, '123{Enter}');
    const alert = within(screen.getByRole('dialog')).getByRole('alert');
    expect(alert.textContent).toBe('Код складається з 6 цифр');
    expect(field.getAttribute('aria-describedby')).toBe(alert.id);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(calls(fn, STEP_UP)).toHaveLength(0);
  });

  it('keeps the dialog after a wrong code: error linked to the field, field empty and focused', async () => {
    const fn = queued({
      [ACTION]: [need, done],
      [STEP_UP]: [() => json(400, errBody('step_up_invalid', 'raw')), accepted],
    });
    const result = setup();
    await start();
    const field = (await screen.findByLabelText('Код із застосунку')) as HTMLInputElement;
    await userEvent.type(field, '111111{Enter}');
    const dialog = screen.getByRole('dialog');
    await waitFor(() =>
      expect(within(dialog).getByRole('alert').textContent).toMatch(/Невірний код/),
    );
    expect(within(dialog).getByRole('alert').id).toBe(field.getAttribute('aria-describedby'));
    expect(field.value).toBe('');
    expect(document.activeElement).toBe(field);
    expect(result).not.toHaveBeenCalled();
    await userEvent.type(field, '222222{Enter}');
    await waitFor(() => expect(result).toHaveBeenCalledWith('ok'));
    expect(calls(fn, STEP_UP)).toHaveLength(2);
    expect(calls(fn, ACTION)).toHaveLength(2);
  });

  it('tells that the step-up is locked', async () => {
    queued({
      [ACTION]: [need],
      [STEP_UP]: [() => json(429, errBody('step_up_locked', 'raw'))],
    });
    setup();
    await start();
    await userEvent.type(await screen.findByLabelText('Код із застосунку'), '111111{Enter}');
    await waitFor(() =>
      expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(
        /Забагато невдалих спроб/,
      ),
    );
  });

  it('cancel and Escape give up: the action is not repeated and the focus goes back', async () => {
    const fn = queued({ [ACTION]: [need], [STEP_UP]: [accepted] });
    const result = setup();
    await start();
    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    await waitFor(() =>
      expect(result).toHaveBeenCalledWith(
        'step_up_cancelled: Дію не виконано: підтвердження кодом скасовано.',
      ),
    );
    expect(calls(fn, ACTION)).toHaveLength(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Do it' }));
  });

  it('one dialog serves two waiting requests', async () => {
    const fn = queued({ [ACTION]: [need, need, done], [STEP_UP]: [accepted] });
    const result = vi.fn();
    render(
      <StepUpProvider>
        <Starter onResult={result} />
        <Starter onResult={result} />
      </StepUpProvider>,
    );
    const [a, b] = screen.getAllByRole('button', { name: 'Do it' });
    // Both fire before the first answer is shown.
    await Promise.all([userEvent.click(a!), userEvent.click(b!)]);
    await screen.findByRole('dialog');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await userEvent.type(screen.getByLabelText('Код із застосунку'), '123456{Enter}');
    await waitFor(() => expect(result).toHaveBeenCalledTimes(2));
    expect(calls(fn, STEP_UP)).toHaveLength(1);
  });

  it('a 401 while it is open closes it and cancels the action', async () => {
    queued({ [ACTION]: [need], [STEP_UP]: [() => json(401, errBody('unauthorized', 'x'))] });
    const result = setup();
    await start();
    await userEvent.type(await screen.findByLabelText('Код із застосунку'), '123456{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(result).toHaveBeenCalled());
  });
});

describe('without the provider', () => {
  it('the error stays an error with its own text, not the generic "no rights"', async () => {
    queued({ [ACTION]: [need] });
    const result = vi.fn();
    render(<Starter onResult={result} />);
    await start();
    await waitFor(() =>
      expect(result).toHaveBeenCalledWith(
        'step_up_required: Підтвердіть дію кодом із застосунку і повторіть.',
      ),
    );
  });
});
