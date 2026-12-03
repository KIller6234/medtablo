import { z } from 'zod';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** Board colour themes of the prototype (`THEMES`): blue, green and the high-contrast one. */
export const THEME_IDS = ['blue', 'green', 'contrast'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const DEFAULT_THEME: ThemeId = 'blue';

export const themeSchema = z.enum(THEME_IDS);

/** Board look of an organization: one theme and the large-letters mode, for every screen. */
export const appearanceSchema = z.object({ theme: themeSchema, largeText: z.boolean() });
export type Appearance = z.infer<typeof appearanceSchema>;

/** PUT body: the whole look at once (two fields), nothing else is accepted. */
export const appearanceUpdateSchema = appearanceSchema.strict();
export type AppearanceUpdate = z.input<typeof appearanceUpdateSchema>;

/** A stored value that is not a known theme (older data, manual edit) falls back to the default. */
export const toThemeId = (v: unknown): ThemeId =>
  (THEME_IDS as readonly unknown[]).includes(v) ? (v as ThemeId) : DEFAULT_THEME;

/** The board look of an organization row (shared by the admin API and the player state). */
export const toLook = (o: { theme: unknown; largeText: boolean }): Appearance => ({
  theme: toThemeId(o.theme),
  largeText: o.largeText,
});

/** Limits of the organization name and subtitle shown in the board header. */
export const ORGANIZATION_LIMITS = { name: 120, subtitle: 120 } as const;

export const orgText = (max: number, min = 0) =>
  nfc(
    z
      .string()
      .trim()
      .min(min, 'Вкажіть назву закладу')
      .max(max, `Не більше ${max} символів`)
      .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
  );

/** What the admin edits on the "Вигляд" tab: the header of the board (the logo waits for the customer). */
export const organizationProfileSchema = z.object({
  name: orgText(ORGANIZATION_LIMITS.name, 1),
  subtitle: orgText(ORGANIZATION_LIMITS.subtitle),
});
export type OrganizationProfile = z.infer<typeof organizationProfileSchema>;

/** PUT body: both fields, nothing else (`logoUrl`, `organizationId`, `translations` are rejected). */
export const organizationProfileUpdateSchema = organizationProfileSchema.strict();
export type OrganizationProfileUpdate = z.input<typeof organizationProfileUpdateSchema>;
