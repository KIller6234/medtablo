import { describe, expect, it } from 'vitest';
import { kbArticleInputSchema } from './kb.js';
import { parseInline, parseKb, safeHttpsUrl } from './kb-render.js';

describe('parseKb', () => {
  it('makes headings, paragraphs and lists; a blank line ends a paragraph', () => {
    const blocks = parseKb(
      ['# Title', '', 'one', 'two', '', '- a', '- b', '', '1. x', '2) y', '### Small'].join('\n'),
    );
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'heading']);
    expect(blocks[0]).toMatchObject({ level: 2 });
    expect(blocks[4]).toMatchObject({ level: 3 });
    expect(blocks[1]).toEqual({ type: 'paragraph', inlines: [{ type: 'text', text: 'one two' }] });
    expect(blocks[2]).toMatchObject({ ordered: false });
    expect((blocks[2] as { items: unknown[] }).items).toHaveLength(2);
    expect(blocks[3]).toMatchObject({ ordered: true });
  });

  it('returns nothing for an empty text', () => {
    expect(parseKb('')).toEqual([]);
    expect(parseKb('\n\n  \n')).toEqual([]);
  });

  it('keeps raw HTML as text: there is no way to produce a tag', () => {
    const blocks = parseKb('<script>alert(1)</script> <img src=x onerror=alert(1)>');
    expect(blocks).toEqual([
      {
        type: 'paragraph',
        inlines: [{ type: 'text', text: '<script>alert(1)</script> <img src=x onerror=alert(1)>' }],
      },
    ]);
  });
});

describe('links', () => {
  it('accepts only https addresses', () => {
    expect(parseInline('see [site](https://example.org/a?b=1) now')).toEqual([
      { type: 'text', text: 'see ' },
      { type: 'link', text: 'site', href: 'https://example.org/a?b=1' },
      { type: 'text', text: ' now' },
    ]);
    for (const bad of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html;base64,AAAA',
      'http://example.org',
      'ftp://example.org',
      '//example.org',
      '/relative',
      'https://user:pass@example.org',
      `https://example.org/${'a'.repeat(600)}`,
    ]) {
      const out = parseInline(`[x](${bad})`);
      expect(
        out.some((p) => p.type === 'link'),
        bad,
      ).toBe(false);
    }
    expect(safeHttpsUrl('https://example.org')).toBe('https://example.org/');
  });

  it('makes bold text', () => {
    expect(parseInline('a **b** c')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'bold', text: 'b' },
      { type: 'text', text: ' c' },
    ]);
  });
});

describe('article schema', () => {
  const ok = {
    slug: 'pair-screen',
    category: 'screens',
    title: 'Т',
    body: 'Текст',
    published: true,
  };
  it('accepts a minimal article and defaults the rest', () => {
    expect(kbArticleInputSchema.parse(ok)).toMatchObject({
      titleEn: null,
      bodyEn: null,
      sortOrder: 100,
    });
  });
  it('refuses a bad slug, an unknown category, control characters and extra keys', () => {
    for (const bad of [
      { ...ok, slug: 'Bad Slug' },
      { ...ok, slug: '-a' },
      { ...ok, slug: 'a--b' },
      { ...ok, category: 'x' },
      { ...ok, title: 'a\u202Eb' },
      { ...ok, body: 'a\u0000b' },
      { ...ok, body: '' },
      { ...ok, extra: 1 },
    ]) {
      expect(kbArticleInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
