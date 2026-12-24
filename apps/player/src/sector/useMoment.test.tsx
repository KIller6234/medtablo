// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMoment } from './useMoment.js';

let renders = 0;
function Probe({ now }: { now: () => Date }) {
  const ms = useMoment(now);
  renders++;
  return <span data-testid="ms">{ms}</span>;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date('2026-12-23T10:00:05Z'));
  renders = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useMoment', () => {
  it('moves only when the minute changes, not at every 10 s tick', () => {
    const { getByTestId } = render(<Probe now={() => new Date()} />);
    const first = getByTestId('ms').textContent;
    const before = renders;
    act(() => void vi.advanceTimersByTime(30_000));
    // 10:00:35: the same minute: the value stays and the board is not drawn again.
    expect(getByTestId('ms').textContent).toBe(first);
    expect(renders).toBe(before);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(getByTestId('ms').textContent).not.toBe(first);
  });
});
