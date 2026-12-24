// The theme of the board for the e2e specs that take screenshots in three themes. The theme is changed through
// the API (never in the database): the server keeps the state of a screen in a cache that only a change made
// through the API invalidates, so a changed row would leave the board in the old theme and every "theme"
// screenshot would be the same picture.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import type { AdminApi } from './admin-api.js';

export type BoardTheme = 'blue' | 'green' | 'contrast';

export async function setTheme(api: AdminApi, theme: BoardTheme): Promise<void> {
  const r = await api.ctx.put('/api/appearance', { data: { theme, largeText: false } });
  expect(r.status(), `PUT /api/appearance ${theme}`).toBe(200);
}

/** The board really shows the theme (the attribute the player sets on its stage), before it is photographed. */
export async function expectTheme(page: Page, theme: BoardTheme): Promise<void> {
  await expect(page.locator('[data-theme]').first()).toHaveAttribute('data-theme', theme, {
    timeout: 30_000,
  });
}

/** Screenshots of one view in the three themes must be three different pictures. */
export function expectDistinctPictures(files: readonly string[], what: string): void {
  const sums = files.map((f) => createHash('md5').update(readFileSync(f)).digest('hex'));
  expect(new Set(sums).size, `${what}: the themes give different pictures`).toBe(sums.length);
}
