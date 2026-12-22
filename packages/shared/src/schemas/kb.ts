// The knowledge base (КК-7, СА-8; ADR 0047): articles written by the platform team, read by every
// clinic. The body is plain text with a tiny markup (see kb-render.ts): never HTML.
import { z } from 'zod';
import { UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** "screens" is the category of the instructions for screens (КК-7). */
export const KB_CATEGORIES = [
  'start',
  'screens',
  'schedule',
  'account',
  'support',
  'other',
] as const;
export type KbCategory = (typeof KB_CATEGORIES)[number];

export const KB_LIMITS = {
  slug: { max: 80 },
  title: { max: 150 },
  body: { max: 20_000 },
  search: { max: 100 },
  sortOrder: { max: 9999 },
} as const;

export const KB_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const line = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize('NFC'))
    .pipe(z.string().trim().min(1).max(max))
    .refine((v) => !UNSAFE_TEXT_RE.test(v), UNSAFE_TEXT_ERROR);
const text = (max: number) =>
  z
    .string()
    .transform((v) => v.normalize('NFC').replace(/\r\n?/g, '\n'))
    .pipe(z.string().trim().min(1).max(max))
    .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(/[\n\t]/g, '')), UNSAFE_TEXT_ERROR);

export const kbArticleInputSchema = z.strictObject({
  slug: z.string().max(KB_LIMITS.slug.max).regex(KB_SLUG_RE),
  category: z.enum(KB_CATEGORIES),
  title: line(KB_LIMITS.title.max),
  body: text(KB_LIMITS.body.max),
  /** English text, optional: a clinic that reads English sees it, the others the Ukrainian one. */
  titleEn: line(KB_LIMITS.title.max).nullable().default(null),
  bodyEn: text(KB_LIMITS.body.max).nullable().default(null),
  published: z.boolean(),
  sortOrder: z.number().int().min(0).max(KB_LIMITS.sortOrder.max).default(100),
});
export type KbArticleInput = z.infer<typeof kbArticleInputSchema>;

const articleBase = {
  id: z.string(),
  slug: z.string(),
  category: z.enum(KB_CATEGORIES),
  title: z.string(),
  titleEn: z.string().nullable(),
  sortOrder: z.number(),
  updatedAt: z.string(),
};
/** The cabinet list: published articles, without the text (a search matches the text on the server). */
export const kbPublicSummarySchema = z.object(articleBase);
export type KbPublicSummary = z.infer<typeof kbPublicSummarySchema>;
export const kbPublicListSchema = z.object({ items: z.array(kbPublicSummarySchema) });
/** One published article with its text. */
export const kbPublicArticleSchema = z.object({
  ...articleBase,
  body: z.string(),
  bodyEn: z.string().nullable(),
});
export type KbPublicArticle = z.infer<typeof kbPublicArticleSchema>;

/** The platform: every article, drafts too. */
export const kbPlatformArticleSchema = kbPublicArticleSchema.extend({
  published: z.boolean(),
  createdAt: z.string(),
  updatedBy: z.string(),
});
export type KbPlatformArticle = z.infer<typeof kbPlatformArticleSchema>;
export const kbPlatformListSchema = z.object({ items: z.array(kbPlatformArticleSchema) });
