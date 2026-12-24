// Binds a screen to a board template in the constructor of the common tab "Екрани" (ADR 0055) and goes back to the
// product tab the spec came from. One helper for every sector spec: the choice lives in one place now.
import { expect, type Page } from '@playwright/test';

export type TemplateLabel =
  | 'Лікарі (МедТабло)'
  | 'Розклад занять (освіта)'
  | 'Тренування (спорт)'
  | 'Афіша (культура)'
  | 'Відправлення (транспорт)';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Розділи' });

/**
 * `target`: the name of the group, hall or stop, or `null` for "all" (a conscious choice, never the default).
 * `back`: the name of the tab to return to ("Спорт"), or null to stay on "Екрани".
 */
export async function bindScreen(
  page: Page,
  screenName: string,
  template: TemplateLabel,
  target: string | null,
  back: string | null,
): Promise<void> {
  await nav(page).getByRole('link', { name: 'Екрани' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Екрани' })).toBeVisible();
  await page.getByRole('button', { name: `Перенести: ${screenName}` }).click();
  const panel = page.getByRole('group', { name: `Редагування екрана ${screenName}` });
  await panel.getByLabel(`Шаблон табло екрана ${screenName}`).selectOption({ label: template });
  if (template !== 'Лікарі (МедТабло)') {
    const select = panel.getByLabel(new RegExp(`^(Група|Зал|Зупинка) екрана ${screenName}$`));
    await expect(select).toBeEnabled();
    await select.selectOption(target === null ? { index: 1 } : { label: target });
    if (target === null) await expect(select.locator('option:checked')).toHaveText(/^Усі /);
  }
  await panel.getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.getByText(`Екран «${screenName}» збережено`).first()).toBeVisible();
  if (back) {
    await nav(page).getByRole('link', { name: back }).click();
    await expect(page.getByRole('heading', { level: 1, name: back })).toBeFocused();
  }
}
