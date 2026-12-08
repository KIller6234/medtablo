// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { BrandingSection } from './BrandingSection.js';

const GET = 'GET /api/platform/clients/c1/branding';
const empty = { displayName: null, brandColor: null, logo: null };

const open = async (onDone = vi.fn()) => {
  render(<BrandingSection clientId="c1" onDone={onDone} />);
  await userEvent.click(screen.getByRole('button', { name: 'Показати брендування' }));
  return onDone;
};
const sent = (fetch: ReturnType<typeof mockApi>, method: string) =>
  fetch.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([, init]) => JSON.parse(String(init!.body)) as unknown);

afterEach(() => vi.unstubAllGlobals());

describe('BrandingSection', () => {
  it('asks for nothing until it is opened', () => {
    const fetch = mockApi({});
    render(<BrandingSection clientId="c1" onDone={vi.fn()} />);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('saves the name and the colour with a reason', async () => {
    const fetch = mockApi({
      [GET]: () => json(200, empty),
      'PATCH /api/platform/clients/c1/branding': () => json(200, {}),
    });
    const onDone = await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Змінити назву й колір' }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.type(dialog.getByLabelText('Відображувана назва'), 'Надія');
    await userEvent.type(dialog.getByLabelText('Колір бренду'), '#AABBCC');
    await userEvent.type(dialog.getByLabelText('Причина'), 'прохання клієнта');
    await userEvent.click(dialog.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(sent(fetch, 'PATCH')).toEqual([
      { displayName: 'Надія', brandColor: '#AABBCC', reason: 'прохання клієнта' },
    ]);
  });

  it('sends the file as base64 and refuses SVG before sending', async () => {
    const fetch = mockApi({
      [GET]: () => json(200, empty),
      'PUT /api/platform/clients/c1/logo': () =>
        json(415, errBody('logo_unsupported_type', 'Непідтримуваний тип файлу')),
    });
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Змінити логотип' }));
    const dialog = within(screen.getByRole('dialog'));
    const input = dialog.getByLabelText('Файл логотипа');
    await userEvent.type(dialog.getByLabelText('Причина'), 'r');
    const save = dialog.getByRole('button', { name: 'Зберегти' });
    await userEvent.upload(input, new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }), {
      applyAccept: false,
    });
    await userEvent.click(save);
    expect(sent(fetch, 'PUT')).toEqual([]);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await userEvent.upload(input, new File(['abc'], 'a.png', { type: 'image/png' }));
    await userEvent.click(save);
    expect((await dialog.findByRole('alert')).textContent).toContain('Непідтримуваний');
    expect(sent(fetch, 'PUT')).toEqual([{ data: 'YWJj', reason: 'r' }]);
  });
});
