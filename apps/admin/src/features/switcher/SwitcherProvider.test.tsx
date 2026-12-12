// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json } from '../../test/helpers.js';
import { SwitcherProvider, useSwitcher } from './SwitcherProvider.js';

const body = (branchId: string | null) => ({
  products: [{ code: 'medical', name: 'МедТабло' }],
  branches: [
    { id: 'b1', name: 'One', address: '' },
    { id: 'b2', name: 'Two', address: '' },
  ],
  selected: { productCode: 'medical', branchId },
  truncated: false,
});

function Probe() {
  const state = useSwitcher();
  return (
    <div>
      <output aria-label="branch">{state?.info.selected.branchId ?? 'none'}</output>
      <button onClick={() => state?.select({ branchId: 'b1' })}>b1</button>
      <button onClick={() => state?.select({ branchId: 'b2' })}>b2</button>
    </div>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

describe('SwitcherProvider races', () => {
  it('drops a slower, older answer', async () => {
    const pending: { url: string; resolve: (r: Response) => void; signal?: AbortSignal | null }[] =
      [];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (url: string, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('x', 'AbortError')),
            );
            pending.push({ url, resolve, signal: init?.signal });
          }),
      ),
    );
    render(
      <SwitcherProvider userId="u1">
        <Probe />
      </SwitcherProvider>,
    );
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0]!.resolve(json(200, body(null))));
    await waitFor(() => expect(screen.getByLabelText('branch').textContent).toBe('none'));

    await act(async () => screen.getByText('b1').click());
    await act(async () => screen.getByText('b2').click());
    await waitFor(() => expect(pending).toHaveLength(3));
    expect(pending[1]!.signal?.aborted).toBe(true);
    // The newer answer arrives first, the older one later (even if it were not aborted).
    await act(async () => pending[2]!.resolve(json(200, body('b2'))));
    await act(async () => pending[1]!.resolve(json(200, body('b1'))));
    expect(screen.getByLabelText('branch').textContent).toBe('b2');
  });
});
