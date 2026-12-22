// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccessContext } from '../access/AccessProvider.js';
import { errBody, json, mockApi } from '../../test/helpers.js';
import { BoardBrandPanel } from './BoardBrandPanel.js';

const URL = '/api/organization/board-brand';
const IMG = `/api/player/logo/${'a'.repeat(64)}-${'b'.repeat(32)}`;
const EMPTY = { bgColor: null, image: null, dim: 85, footerUk: null, footerEn: null };
const WITH_IMAGE = {
  ...EMPTY,
  image: { url: IMG, width: 1280, height: 720, bytes: 1000, updatedAt: '2026-12-24T10:00:00.000Z' },
};
const LOOK = { theme: 'blue', largeText: false };
const base = {
  [`GET ${URL}`]: () => json(200, EMPTY),
  'GET /api/appearance': () => json(200, LOOK),
};
const SAVE = 'Зберегти оформлення табло';
const bodyOf = (fetch: ReturnType<typeof mockApi>, i: number) =>
  JSON.parse(String(fetch.mock.calls[i]?.[1]?.body)) as Record<string, unknown>;

afterEach(() => vi.unstubAllGlobals());

describe('BoardBrandPanel', () => {
  it('the owner picks a colour and writes both footers; the contrast of the text is shown', async () => {
    const fetch = mockApi({
      ...base,
      [`PUT ${URL}`]: () => json(200, { ...EMPTY, bgColor: '#fab507', footerUk: 'Реєстратура' }),
    });
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Колір' }));
    await userEvent.type(screen.getByLabelText(/Колір фону/), '#FAB507');
    expect(screen.getByText(/Текст на фоні: чорний, контраст \d+,?\.?\d*:1/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText('Напис українською'), 'Реєстратура');
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByText(/Оформлення табло збережено/)).toBeTruthy();
    const put = fetch.mock.calls.find(([, init]) => init?.method === 'PUT')!;
    expect(JSON.parse(String(put[1]?.body))).toEqual({
      bgColor: '#fab507',
      dim: 85,
      footerUk: 'Реєстратура',
      footerEn: '',
    });
  });

  it('refuses a wrong colour before sending and focuses the field', async () => {
    const fetch = mockApi(base);
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Колір' }));
    const color = screen.getByLabelText(/Колір фону/);
    await userEvent.type(color, 'red');
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(color.getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(color));
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('refuses markup and addresses in the footer before sending', async () => {
    const fetch = mockApi(base);
    render(<BoardBrandPanel canEdit />);
    const field = await screen.findByLabelText('Напис українською');
    await userEvent.type(field, 'див. https://x.example');
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getAllByText(
        'Лише простий текст: без посилань, HTML, адрес пошти, назв сайтів і номерів телефонів',
      ).length,
    ).toBeGreaterThan(0);
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it.each(['пишіть a@b.ua', 'тел. 044 123 45 67', 'див. clinic.com.ua'])(
    'refuses an e-mail, a phone or a domain in the footer before sending: %s',
    async (text) => {
      const fetch = mockApi(base);
      render(<BoardBrandPanel canEdit />);
      const field = await screen.findByLabelText('Напис українською');
      await userEvent.type(field, text);
      await userEvent.click(screen.getByRole('button', { name: SAVE }));
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
    },
  );

  it('tells that everyone sees the footer on the sign-in page', async () => {
    mockApi(base);
    render(<BoardBrandPanel canEdit />);
    expect(await screen.findByText(/бачать усі, хто відкриє сторінку входу/)).toBeTruthy();
  });

  it('when the picture is uploaded but the save fails: says so and reads the state again', async () => {
    let gets = 0;
    const fetch = mockApi({
      'GET /api/appearance': () => json(200, LOOK),
      [`GET ${URL}`]: () => json(200, ++gets === 1 ? EMPTY : WITH_IMAGE),
      [`PUT ${URL}/background`]: () => json(200, WITH_IMAGE),
      [`PUT ${URL}`]: () => json(500, errBody('x', 'Збій')),
    });
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Зображення' }));
    await userEvent.upload(
      screen.getByLabelText(/Файл зображення/),
      new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }),
    );
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Зображення завантажено, але решту не збережено',
    );
    await waitFor(() => expect(gets).toBe(2));
    expect(
      fetch.mock.calls.filter(([u]) => String(u) === URL && !('method' in {})).length,
    ).toBeGreaterThan(0);
    expect(await screen.findByText(/Поточне зображення: 1280×720/)).toBeTruthy();
  });

  it('checks type and size of a picture in the browser; SVG is refused', async () => {
    const fetch = mockApi(base);
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Зображення' }));
    const input = screen.getByLabelText(/Файл зображення/);
    await userEvent.upload(input, new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }), {
      applyAccept: false,
    });
    expect((await screen.findByRole('alert')).textContent).toContain('SVG не підтримується');
    const big = new File([new Uint8Array(1024 * 1024 + 1)], 'big.png', { type: 'image/png' });
    await userEvent.upload(input, big);
    expect((await screen.findByRole('alert')).textContent).toContain('не більше 1 МБ');
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('uploads the chosen picture first, then saves the veil and the footers', async () => {
    const fetch = mockApi({
      ...base,
      [`PUT ${URL}/background`]: () => json(200, WITH_IMAGE),
      [`PUT ${URL}`]: () => json(200, { ...WITH_IMAGE, dim: 90 }),
    });
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Зображення' }));
    await userEvent.upload(
      screen.getByLabelText(/Файл зображення/),
      new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' }),
    );
    expect(await screen.findByText(/ще не збережено/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByText(/Оформлення табло збережено/)).toBeTruthy();
    const methods = fetch.mock.calls.map(([u, init]) => `${init?.method ?? 'GET'} ${u}`);
    expect(methods.slice(-2)).toEqual([`PUT ${URL}/background`, `PUT ${URL}`]);
    expect(bodyOf(fetch, fetch.mock.calls.length - 1)).toMatchObject({ bgColor: null });
  });

  it('image mode without a picture asks for a file and sends nothing', async () => {
    const fetch = mockApi(base);
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('radio', { name: 'Зображення' }));
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect((await screen.findByRole('alert')).textContent).toContain('Виберіть файл зображення');
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('removing the picture asks first and then deletes it', async () => {
    const fetch = mockApi({
      [`GET ${URL}`]: () => json(200, WITH_IMAGE),
      'GET /api/appearance': () => json(200, LOOK),
      [`DELETE ${URL}/background`]: () => json(200, EMPTY),
    });
    render(<BoardBrandPanel canEdit />);
    await userEvent.click(await screen.findByRole('button', { name: 'Видалити зображення' }));
    expect(await screen.findByText(/знову стане з кольором теми/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Видалити' }));
    await waitFor(() =>
      expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true),
    );
    expect(await screen.findByText(/Зображення видалено/)).toBeTruthy();
  });

  it('the veil slider never goes below the floor the server keeps', async () => {
    mockApi({ ...base, [`GET ${URL}`]: () => json(200, WITH_IMAGE) });
    render(<BoardBrandPanel canEdit />);
    const slider = (await screen.findByLabelText(/Затемнення зображення/)) as HTMLInputElement;
    expect(Number(slider.min)).toBeGreaterThanOrEqual(70);
    expect(slider.max).toBe('95');
  });

  it('shows the server error', async () => {
    mockApi({ ...base, [`PUT ${URL}`]: () => json(500, errBody('x', 'Збій')) });
    render(<BoardBrandPanel canEdit />);
    await userEvent.type(await screen.findByLabelText('Напис українською'), 'Привіт');
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect((await screen.findByRole('alert')).textContent).toContain('Збій');
  });

  it('others only read (no controls)', async () => {
    mockApi({ ...base, [`GET ${URL}`]: () => json(200, { ...EMPTY, footerUk: 'Привіт' }) });
    render(<BoardBrandPanel canEdit={false} />);
    expect(await screen.findByText('Привіт')).toBeTruthy();
    expect(screen.queryByRole('button', { name: SAVE })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('without the branding option the panel says so and asks the server for nothing', async () => {
    const fetch = mockApi({ 'GET /api/appearance': () => json(200, LOOK) });
    render(
      <AccessContext.Provider
        value={{
          status: 'active',
          endsAt: null,
          readOnly: false,
          suspendsAt: null,
          options: ['queue'],
          startsAt: null,
          support: null,
        }}
      >
        <BoardBrandPanel canEdit />
      </AccessContext.Provider>,
    );
    expect(await screen.findByText(/Власний бренд вимкнено/)).toBeTruthy();
    expect(fetch.mock.calls.some(([u]) => String(u).includes('board-brand'))).toBe(false);
  });
});
