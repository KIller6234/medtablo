// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RenderGuard } from './RenderGuard.js';

function Boom(): never {
  throw new Error('boom');
}
afterEach(cleanup);

describe('RenderGuard', () => {
  it('passes children through', () => {
    const recover = vi.fn(() => () => undefined);
    render(
      <RenderGuard recover={recover}>
        <p>ok</p>
      </RenderGuard>,
    );
    expect(screen.getByText('ok')).toBeTruthy();
    expect(recover).not.toHaveBeenCalled();
  });
  it('a render error shows the static message and starts recovery once', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const cancel = vi.fn();
    const recover = vi.fn(() => cancel);
    const { unmount } = render(
      <RenderGuard recover={recover}>
        <Boom />
      </RenderGuard>,
    );
    expect(screen.getByRole('alert').textContent).toBe('Помилка відображення, повторна спроба…');
    expect(recover).toHaveBeenCalledTimes(1);
    unmount();
    expect(cancel).toHaveBeenCalled();
    spy.mockRestore();
  });
});
