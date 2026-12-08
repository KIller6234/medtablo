// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { BrandingPanel } from './BrandingPanel.js';

const SAVED = { displayName: 'Надія', brandColor: '#112233' };
const GET = 'GET /api/organization/branding';
const PUT = 'PUT /api/organization/branding';

afterEach(() => vi.unstubAllGlobals());

describe('BrandingPanel', () => {
  it('the owner changes the name and the colour', async () => {
    const fetch = mockApi({
      [GET]: () => json(200, { displayName: null, brandColor: null }),
      [PUT]: () => json(200, SAVED),
    });
    render(<BrandingPanel canEdit />);
    await userEvent.type(await screen.findByLabelText(/Відображувана назва/), 'Надія');
    await userEvent.type(screen.getByLabelText(/Колір бренду/), '#112233');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти оформлення' }));
    expect(await screen.findByText(/Оформлення збережено/)).toBeTruthy();
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual(SAVED);
  });

  it('refuses a wrong colour before sending and focuses the field', async () => {
    const fetch = mockApi({ [GET]: () => json(200, SAVED) });
    render(<BrandingPanel canEdit />);
    const color = await screen.findByLabelText(/Колір бренду/);
    await userEvent.clear(color);
    await userEvent.type(color, 'red');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти оформлення' }));
    expect(color.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(color));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('shows the server error', async () => {
    mockApi({ [GET]: () => json(200, SAVED), [PUT]: () => json(500, errBody('x', 'Збій')) });
    render(<BrandingPanel canEdit />);
    await userEvent.type(await screen.findByLabelText(/Відображувана назва/), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Зберегти оформлення' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Збій');
  });

  it('others only read', async () => {
    mockApi({ [GET]: () => json(200, SAVED) });
    render(<BrandingPanel canEdit={false} />);
    expect(await screen.findByText('Надія')).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('лише власник');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
