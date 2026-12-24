import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewUrl } from './previewUrl.js';

afterEach(() => vi.unstubAllEnvs());

describe('previewUrl', () => {
  it('is a root-relative link to the board with the template and the theme', () => {
    expect(previewUrl('sport', 'green', null)).toBe('/?preview=sport&theme=green');
  });

  it('adds a fixed language only when one is chosen', () => {
    expect(previewUrl('medical', 'blue', 'en')).toBe('/?preview=medical&theme=blue&lang=en');
  });

  it('follows the origin of the board when it is set (development)', () => {
    vi.stubEnv('VITE_PLAYER_ORIGIN', 'http://localhost:5174');
    expect(previewUrl('transport', 'contrast', 'uk')).toBe(
      'http://localhost:5174/?preview=transport&theme=contrast&lang=uk',
    );
  });

  it('ignores the development origin in a production build (it is never baked into the shipped cabinet)', () => {
    vi.stubEnv('VITE_PLAYER_ORIGIN', 'http://localhost:5174');
    vi.stubEnv('PROD', true);
    expect(previewUrl('sport', 'blue', null)).toBe('/?preview=sport&theme=blue');
  });
});
