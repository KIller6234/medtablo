// @vitest-environment jsdom
import type { AlertStatusView } from '@medtablo/shared';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AlertMapPreview } from './AlertMapPreview.js';

const status = (over: Partial<AlertStatusView> = {}): AlertStatusView => ({
  status: 'ok',
  hasData: true,
  consecutiveErrors: 0,
  unknownRegions: 0,
  ignoredTypes: {},
  lastError: null,
  lastSuccessAt: null,
  nextAttemptAt: null,
  level: 'none',
  source: 'api',
  ...over,
});
afterEach(cleanup);

describe('AlertMapPreview', () => {
  it('draws the oblasts by status, outlines the own one and names it in text', () => {
    const map = 'NNNNNNNNNNNNNNNNNNNNNRNNNNN';
    const { container } = render(
      <AlertMapPreview status={status({ map, oblast: 21, level: 'red' })} />,
    );
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'Карта тривог. Ваш регіон: Харківська — Тривога',
    );
    expect(container.querySelectorAll('path[data-status="R"]')).toHaveLength(1);
    expect(container.querySelector('[data-selected]')).toBeTruthy();
    expect(container.querySelector('[aria-hidden="true"]')?.textContent).not.toContain(
      'Немає даних',
    );
  });
  it('an older server without the map shows "no data" instead of a made-up picture', () => {
    const { container } = render(<AlertMapPreview status={status({ oblast: 21 })} />);
    expect(container.querySelectorAll('path[data-status="U"]')).toHaveLength(26);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Немає даних про тривоги');
    expect(container.querySelector('figure')?.getAttribute('data-has-data')).toBe('false');
  });
  it('no region selected: says so', () => {
    render(<AlertMapPreview status={status({ map: 'N'.repeat(27), oblast: null })} />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('Область не вибрано');
  });
});
