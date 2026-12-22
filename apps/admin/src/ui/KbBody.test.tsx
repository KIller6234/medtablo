// @vitest-environment jsdom
// ADR 0047: the text of an article becomes React elements; nothing in it can become HTML.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KbBody } from './KbBody.js';

describe('KbBody', () => {
  it('renders headings, lists, bold text and https links', () => {
    const { container } = render(
      <KbBody
        text={[
          '# Крок',
          'Текст з **жирним** і [сайтом](https://example.org/a).',
          '',
          '- один',
          '- два',
          '',
          '1. перший',
        ].join('\n')}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Крок' })).toBeTruthy();
    expect(container.querySelectorAll('ul li')).toHaveLength(2);
    expect(container.querySelectorAll('ol li')).toHaveLength(1);
    expect(container.querySelector('strong')?.textContent).toBe('жирним');
    const link = screen.getByRole('link', { name: /^сайтом/ });
    // The new tab is announced and the address is visible next to the link.
    expect(link.textContent).toContain('відкриється в новій вкладці');
    expect(container.textContent).toContain('(example.org)');
    expect(link.getAttribute('href')).toBe('https://example.org/a');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('shows a tag as text and makes no element, no handler and no foreign link', () => {
    const { container } = render(
      <KbBody
        text={[
          '<script>window.__x = 1</script><img src=x onerror="window.__x = 2">',
          '[a](javascript:alert(1)) [b](data:text/html,x) [c](http://example.org) [d](//example.org)',
        ].join('\n\n')}
      />,
    );
    expect(container.querySelector('script, img')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('<script>window.__x = 1</script>');
    expect((window as unknown as { __x?: number }).__x).toBeUndefined();
  });

  it('renders an empty text as nothing', () => {
    const { container } = render(<KbBody text="" />);
    expect(container.innerHTML).toBe('');
  });
});

describe('KbBody heading levels', () => {
  it('starts right below the title of the page and never skips a level', () => {
    render(<KbBody text={['## Один', '### Два'].join('\n')} headingBase={4} />);
    expect(screen.getByRole('heading', { level: 4, name: 'Один' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 5, name: 'Два' })).toBeTruthy();
  });
});
