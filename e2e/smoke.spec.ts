import { expect, test } from '@playwright/test';

// Placeholder until the real MVP scenario (task 3.5): checks the browser pipeline works.
test('smoke: browser renders a page', async ({ page }) => {
  await page.setContent('<h1>MedTablo</h1>');
  await expect(page.locator('h1')).toHaveText('MedTablo');
});
