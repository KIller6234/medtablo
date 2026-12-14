// @vitest-environment jsdom
import type { PlayerState } from '@medtablo/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Board } from './Board.js';

const doctors = Array.from({ length: 20 }, (_, i) => ({
  id: `d${i}`,
  floorNumber: 1,
  spec: `Спец ${i}`,
  name: `Лікар ${i}`,
  cabinet: String(100 + i),
  hours: ['08:00–14:00', '', '', '', ''],
  note: '',
  isOff: false,
}));
const state = (over: Partial<PlayerState> = {}): PlayerState => ({
  serverTime: '2026-01-05T10:00:00.000Z',
  organization: { name: 'Клініка', subtitle: '', logoUrl: null },
  floor: { number: 1, name: '' },
  look: { theme: 'blue', largeText: false },
  doctors,
  languages: [],
  langRotation: { langs: ['uk'], seconds: 15 },
  ...over,
});
const bodyRows = (c: HTMLElement) => c.querySelectorAll('tbody tr').length;
const firstName = (c: HTMLElement) => c.querySelector('tbody tr')?.textContent ?? '';

beforeEach(() =>
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  }),
);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('board view (R1.7): rows per page and flip period', () => {
  it('defaults: 7 rows, the next page after 10 s', () => {
    const { container } = render(<Board state={state()} />);
    expect(bodyRows(container)).toBe(7);
    expect(firstName(container)).toContain('Лікар 0');
    act(() => void vi.advanceTimersByTime(9_000));
    expect(firstName(container)).toContain('Лікар 0');
    act(() => void vi.advanceTimersByTime(1_000));
    expect(firstName(container)).toContain('Лікар 7');
  });

  it('takes the rows count from the state (3 and 15, the bounds)', () => {
    const a = render(<Board state={state({ boardView: { rowsPerPage: 3, pageSeconds: 10 } })} />);
    expect(bodyRows(a.container)).toBe(3);
    a.unmount();
    const b = render(<Board state={state({ boardView: { rowsPerPage: 15, pageSeconds: 10 } })} />);
    expect(bodyRows(b.container)).toBe(15);
  });

  it('takes the period from the state (5 s and 60 s)', () => {
    const a = render(<Board state={state({ boardView: { rowsPerPage: 7, pageSeconds: 5 } })} />);
    act(() => void vi.advanceTimersByTime(5_000));
    expect(firstName(a.container)).toContain('Лікар 7');
    a.unmount();
    const b = render(<Board state={state({ boardView: { rowsPerPage: 7, pageSeconds: 60 } })} />);
    act(() => void vi.advanceTimersByTime(59_000));
    expect(firstName(b.container)).toContain('Лікар 0');
    act(() => void vi.advanceTimersByTime(1_000));
    expect(firstName(b.container)).toContain('Лікар 7');
  });

  it('fewer doctors than rows: one page, no flipping', () => {
    const { container } = render(
      <Board
        state={state({
          doctors: doctors.slice(0, 2),
          boardView: { rowsPerPage: 15, pageSeconds: 5 },
        })}
      />,
    );
    expect(bodyRows(container)).toBe(2);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(bodyRows(container)).toBe(2);
  });
});
