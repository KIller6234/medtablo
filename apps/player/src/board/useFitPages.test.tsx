// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFitPages } from './useFitPages.js';

const FALLBACK = 7;
let seen: number[] = [];

function Probe({ total }: { total: number }) {
  const area = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLTableElement>(null);
  seen = useFitPages(total, FALLBACK, area, measure, []);
  return (
    <div ref={area}>
      <table ref={measure}>
        <thead>
          <tr>
            <th>h</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: total }, (_, i) => (
            <tr key={i}>
              <td>r</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

describe('useFitPages', () => {
  beforeEach(() => {
    // jsdom has no layout: every row is 100 px, the head 0, the area 251 px -> 2 rows per page.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const h = this.tagName === 'TR' && this.parentElement?.tagName === 'TBODY' ? 100 : 0;
      return { height: h } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(251);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('measures, then falls back on an empty list, then measures the same list again', () => {
    const { rerender } = render(<Probe total={5} />);
    expect(seen).toEqual([2, 2, 1]);
    rerender(<Probe total={0} />);
    expect(seen).toEqual([]);
    rerender(<Probe total={5} />);
    expect(seen).toEqual([2, 2, 1]);
  });
});
