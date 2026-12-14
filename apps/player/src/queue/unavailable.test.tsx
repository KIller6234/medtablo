// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { QueueUnavailableBadge } from './QueueUnavailableBadge.js';
import { queueUnavailable } from './view.js';

describe('queueUnavailable', () => {
  it('is true only for a live block with ok=false', () => {
    expect(queueUnavailable({ ok: false, updatedAt: '2026-12-12T00:00:00Z', calls: [] })).toBe(
      true,
    );
    expect(queueUnavailable({ ok: true, updatedAt: '2026-12-12T00:00:00Z', calls: [] })).toBe(
      false,
    );
  });
  it('is false when the queue is not enabled (no block): nothing to apologise for', () => {
    expect(queueUnavailable(undefined)).toBe(false);
  });
});

describe('QueueUnavailableBadge', () => {
  it('shows the given label as a status, text only', () => {
    render(<QueueUnavailableBadge label="<b>Черга недоступна</b>" />);
    const el = screen.getByRole('status');
    expect(el.textContent).toBe('<b>Черга недоступна</b>');
    expect(el.querySelector('b')).toBeNull();
  });
});
