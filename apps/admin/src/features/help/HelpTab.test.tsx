// @vitest-environment jsdom
// КК-7: the "Допомога" tab: the published articles, the search by words, one article.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import HelpTab from './HelpTab.js';

const item = (slug: string, title: string, category: string) => ({
  id: slug,
  slug,
  category,
  title,
  titleEn: null,
  sortOrder: 1,
  updatedAt: '2026-12-20T10:00:00.000Z',
});
let urls: string[];
let articleFails = false;

beforeEach(() => {
  urls = [];
  articleFails = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url.startsWith('/api/help/articles/')) {
        if (articleFails) return json(404, errBody('not_found', 'Статтю не знайдено'));
        return json(200, {
          ...item('pair-screen', 'Як підключити екран', 'screens'),
          body: '## Крок 1\n\nВідкрийте **табло**.\n\n- один\n\n<b>не тег</b>',
          bodyEn: null,
        });
      }
      const q = new URL(url, 'http://x').searchParams.get('q');
      if (q === 'нічого') return json(200, { items: [] });
      return json(200, {
        items: [
          item('pair-screen', 'Як підключити екран', 'screens'),
          item('contact-support', 'Як написати в підтримку', 'support'),
        ],
      });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('HelpTab', () => {
  it('lists the articles under the names of their categories', async () => {
    render(<HelpTab />);
    expect(await screen.findByRole('button', { name: 'Як підключити екран' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Інструкції для екранів' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Підтримка' })).toBeTruthy();
  });

  it('searches by the typed words and says when nothing is found', async () => {
    const user = userEvent.setup();
    render(<HelpTab />);
    await screen.findByRole('button', { name: 'Як підключити екран' });
    await user.type(screen.getByLabelText('Пошук за словами'), 'нічого');
    await user.click(screen.getByRole('button', { name: 'Шукати' }));
    expect(await screen.findByText(/Нічого не знайдено/)).toBeTruthy();
    expect(urls.some((u) => u.includes('q=%D0%BD%D1%96%D1%87%D0%BE%D0%B3%D0%BE'))).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Скинути' }));
    expect(await screen.findByRole('button', { name: 'Як написати в підтримку' })).toBeTruthy();
  });

  it('opens an article, shows it as text with a focused title, and goes back', async () => {
    const user = userEvent.setup();
    const { container } = render(<HelpTab />);
    await user.click(await screen.findByRole('button', { name: 'Як підключити екран' }));
    const title = await screen.findByRole('heading', { name: 'Як підключити екран', level: 2 });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(container.querySelector('strong')?.textContent).toBe('табло');
    expect(container.textContent).toContain('<b>не тег</b>');
    expect(container.querySelector('article b')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'До списку статей' }));
    expect(await screen.findByRole('search')).toBeTruthy();
  });

  it('shows the refusal for an article that is gone', async () => {
    const user = userEvent.setup();
    render(<HelpTab />);
    const open = await screen.findByRole('button', { name: 'Як підключити екран' });
    articleFails = true;
    await user.click(open);
    expect((await screen.findByRole('alert')).textContent).toContain('Статтю не знайдено');
  });
});

describe('HelpTab accessibility', () => {
  it('has an h2 on the list and a result line that is in the page before any search', async () => {
    render(<HelpTab />);
    expect(await screen.findByRole('heading', { level: 2, name: 'Статті' })).toBeTruthy();
    const status = screen.getAllByRole('status');
    expect(status.length).toBeGreaterThan(0);
    expect(status.some((el) => el.textContent === '')).toBe(true);
  });

  it('returns the focus to the link of the article after "back", and titles the window', async () => {
    const user = userEvent.setup();
    render(<HelpTab />);
    await user.click(await screen.findByRole('button', { name: 'Як підключити екран' }));
    await screen.findByRole('heading', { level: 2, name: 'Як підключити екран' });
    expect(document.title).toBe('Як підключити екран — Допомога — МедТабло');
    await user.click(screen.getByRole('button', { name: 'До списку статей' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Як підключити екран' }),
      ),
    );
  });
});
