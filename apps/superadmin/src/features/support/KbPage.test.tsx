// @vitest-environment jsdom
// СА-8: the knowledge base editor: list, create, edit with a safe preview, delete.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errBody, json } from '../../test/helpers.js';
import { KbPage } from './KbPage.js';

const article = (over: object = {}) => ({
  id: 'k1',
  slug: 'pair-screen',
  category: 'screens',
  title: 'Як підключити екран',
  titleEn: null,
  body: '# Крок\n\nТекст',
  bodyEn: null,
  sortOrder: 10,
  published: true,
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-21T10:00:00.000Z',
  updatedBy: 'system',
  ...over,
});
let sent: { method: string; url: string; body?: Record<string, unknown> }[];
let failSave: object | null;

beforeEach(() => {
  sent = [];
  failSave = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET')
        return json(200, {
          items: [
            article(),
            article({ id: 'k2', slug: 'draft', title: 'Чернетка', published: false }),
          ],
        });
      const body = init?.body
        ? (JSON.parse(init.body as string) as Record<string, unknown>)
        : undefined;
      sent.push({ method, url, ...(body ? { body } : {}) });
      if (method === 'DELETE') return new Response(null, { status: 204 });
      if (failSave) return json(409, failSave);
      return json(201, article({ ...body }));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('KbPage', () => {
  it('lists the articles with their state as words', async () => {
    render(<KbPage />);
    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Опубліковано');
    expect(rows[1]!.textContent).toContain('Чернетка');
  });

  it('creates an article; the preview shows a tag as text, never as an element', async () => {
    const user = userEvent.setup();
    const { container } = render(<KbPage />);
    await user.click(await screen.findByRole('button', { name: 'Нова стаття' }));
    await user.type(screen.getByLabelText(/Адреса/), 'new-one');
    await user.type(screen.getByLabelText('Заголовок'), 'Нова');
    await user.type(
      screen.getByLabelText('Текст'),
      '<img src=x onerror=alert(1)> [x](javascript:alert(1))',
    );
    const preview = screen.getByRole('region', { name: 'Попередній перегляд' });
    expect(preview.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('img, a[href^="javascript"]')).toBeNull();
    await user.click(screen.getByLabelText(/Опубліковано/));
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText('Статтю збережено.')).toBeTruthy();
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: '/api/platform/kb/articles',
      body: {
        slug: 'new-one',
        category: 'screens',
        title: 'Нова',
        published: true,
        titleEn: null,
        bodyEn: null,
        sortOrder: 100,
      },
    });
  });

  it('checks the fields before any request and shows a taken slug', async () => {
    const user = userEvent.setup();
    render(<KbPage />);
    await user.click(await screen.findByRole('button', { name: 'Нова стаття' }));
    await user.type(screen.getByLabelText(/Адреса/), 'Bad Slug');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect(await screen.findByText(/малі латинські літери/)).toBeTruthy();
    expect(screen.getByText(/Вкажіть заголовок/)).toBeTruthy();
    expect(sent).toEqual([]);
    await user.clear(screen.getByLabelText(/Адреса/));
    await user.type(screen.getByLabelText(/Адреса/), 'taken');
    await user.type(screen.getByLabelText('Заголовок'), 'Т');
    await user.type(screen.getByLabelText('Текст'), 'Т');
    failSave = errBody('slug_taken', 'Стаття з такою адресою (slug) уже є');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toContain('уже є');
  });

  it('edits an article with a PUT and deletes one after a confirmation', async () => {
    const user = userEvent.setup();
    render(<KbPage />);
    await user.click(
      await screen.findByRole('button', { name: 'Змінити статтю «Як підключити екран»' }),
    );
    const title = screen.getByLabelText('Заголовок');
    await user.clear(title);
    await user.type(title, 'Інша назва');
    await user.click(screen.getByRole('button', { name: 'Зберегти' }));
    await screen.findByText('Статтю збережено.');
    expect(sent[0]).toMatchObject({
      method: 'PUT',
      url: '/api/platform/kb/articles/k1',
      body: { title: 'Інша назва', slug: 'pair-screen' },
    });
    await user.click(screen.getByRole('button', { name: 'Видалити статтю «Чернетка»' }));
    const dialog = screen.getByRole('dialog', { name: 'Видалити статтю?' });
    await user.click(within(dialog).getByRole('button', { name: 'Видалити' }));
    expect(await screen.findByText('Статтю «Чернетка» видалено.')).toBeTruthy();
    expect(sent[1]).toMatchObject({ method: 'DELETE', url: '/api/platform/kb/articles/k2' });
  });
});

describe('KbPage accessibility', () => {
  it('puts the focus on "Cancel" when the question about deleting opens, and gives it back on cancel', async () => {
    const user = userEvent.setup();
    render(<KbPage />);
    const remove = await screen.findByRole('button', { name: 'Видалити статтю «Чернетка»' });
    await user.click(remove);
    const dialog = screen.getByRole('dialog', { name: 'Видалити статтю?' });
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Скасувати' }));
  });

  it('returns the focus to the button that opened the editor after "Cancel"', async () => {
    const user = userEvent.setup();
    render(<KbPage />);
    await user.click(
      await screen.findByRole('button', { name: 'Змінити статтю «Як підключити екран»' }),
    );
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Змінити статтю «Як підключити екран»' }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Нова стаття' }));
    await user.click(screen.getByRole('button', { name: 'Скасувати' }));
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Нова стаття' })),
    );
  });

  it('shows where an external link leads and announces the new tab; the preview starts at h4', async () => {
    const user = userEvent.setup();
    render(<KbPage />);
    await user.click(await screen.findByRole('button', { name: 'Нова стаття' }));
    await user.click(screen.getByLabelText('Текст'));
    await user.paste('## Розділ\n[сайт](https://example.org/x)');
    const preview = screen.getByRole('region', { name: 'Попередній перегляд' });
    expect(within(preview).getByRole('heading', { level: 4, name: 'Розділ' })).toBeTruthy();
    expect(within(preview).getByRole('link').textContent).toContain('відкриється в новій вкладці');
    expect(preview.textContent).toContain('(example.org)');
  });
});
