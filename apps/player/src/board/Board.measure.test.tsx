// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Board } from './Board.js';

const doc = (i: number, name = `Лікар ${i}`) => ({
  id: `d${i}`,
  floorNumber: 1,
  spec: 'Терапевт',
  name,
  cabinet: '1',
  hours: ['', '', '', '', ''],
  note: '',
  isOff: false,
});
const make = (doctors: PlayerState['doctors'], serverTime: string): PlayerState => ({
  serverTime,
  organization: { name: 'К', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors,
  languages: [{ code: 'uk', name: 'Українська', strings: {} }],
  langRotation: { langs: ['uk'], seconds: 15 },
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Board measuring', () => {
  it('a poll with the same doctors array does not measure again; a changed array does', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
        unobserve() {}
      },
    );
    const rowReads = vi.fn();
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = this.tagName === 'TR' && this.parentElement?.tagName === 'TBODY';
      if (row) rowReads();
      return { height: row ? 50 : 0 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400);
    const doctors = [doc(1), doc(2), doc(3)];
    const { rerender } = render(<Board state={make(doctors, 't1')} />);
    const first = rowReads.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    // The session hands over a new state object with the SAME doctors array (structural sharing).
    rerender(<Board state={make(doctors, 't2')} />);
    expect(rowReads.mock.calls.length).toBe(first);
    // A changed doctor: new array, measured again.
    rerender(<Board state={make([doc(1), doc(2, 'Інший'), doc(3)], 't3')} />);
    expect(rowReads.mock.calls.length).toBeGreaterThan(first);
  });
});
