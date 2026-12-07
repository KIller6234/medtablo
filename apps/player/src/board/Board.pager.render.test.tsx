// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Board } from './Board.js';

const state: PlayerState = {
  serverTime: '2026-01-05T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors: [],
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
};
afterEach(cleanup);

describe('page counter placement', () => {
  it('goes into the bottom strip when the app gives it a slot', () => {
    const slot = document.body.appendChild(document.createElement('div'));
    const { container } = render(<Board state={state} pagerSlot={slot} />);
    expect(slot.querySelector('footer.pager')).not.toBeNull();
    expect(container.querySelector('footer.pager')).toBeNull();
    slot.remove();
  });
  it('stays in the board without one', () => {
    const { container } = render(<Board state={state} />);
    expect(container.querySelector('footer.pager')).not.toBeNull();
  });
});
