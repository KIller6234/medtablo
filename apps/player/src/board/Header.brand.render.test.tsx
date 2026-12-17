// @vitest-environment jsdom
import { playerStateSchema, type PlayerState } from '@medtablo/shared';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Header } from './Header.js';

afterEach(cleanup);

const state = (brandColor?: string) =>
  playerStateSchema.parse({
    serverTime: '2026-01-07T10:00:00.000Z',
    organization: {
      name: 'Клініка',
      subtitle: '',
      logoUrl: null,
      ...(brandColor === undefined ? {} : { brandColor }),
    },
    floor: null,
    look: { theme: 'blue', largeText: false },
    doctors: [],
  });

function header(s: PlayerState) {
  const { container } = render(<Header state={s} now={() => new Date('2026-01-07T10:00:00Z')} />);
  return container.querySelector('header')!;
}

describe('board header brand colour', () => {
  it('paints a light colour with black text', () => {
    const h = header(state('#fab507'));
    expect(h.style.background).toBe('rgb(250, 181, 7)');
    expect(h.style.color).toBe('rgb(0, 0, 0)');
  });

  it('paints a dark colour with white text', () => {
    const h = header(state('#3b0764'));
    expect(h.style.background).toBe('rgb(59, 7, 100)');
    expect(h.style.color).toBe('rgb(255, 255, 255)');
  });

  it('keeps the theme colours without a brand colour or with a malformed one', () => {
    expect(header(state()).getAttribute('style')).toBeNull();
    cleanup();
    expect(header(state('url(x)')).getAttribute('style')).toBeNull();
  });
});
