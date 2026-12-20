// The schedule widget for a clinic's own website (ADR 0040, task Д5). Used by the server (routes,
// headers), the cabinet (generator) and the widget itself (types only, so no zod reaches its bundle).
import { z } from 'zod';
import { HEX_COLOR_RE } from '../appearance/contrast.js';
import { normalizeAllowEntry, type DomainRules } from './embed.js';

export * from './widget-message.js';

export const WIDGET_LIMITS = {
  /** Active keys per organization. */
  keys: 5,
  /** Allowed sites per key. */
  origins: 10,
  label: 80,
  /** Height of the plain iframe (no script, no auto height). */
  plainHeight: 600,
} as const;

export const WIDGET_THEMES = ['light', 'dark', 'contrast'] as const;
export type WidgetTheme = (typeof WIDGET_THEMES)[number];

const ZONE_RE = /^-?\d{1,3}$/;
const LANG_RE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i;

/** Query of the page and of the data: anything odd falls back, nothing is ever echoed. */
export const widgetQuerySchema = z.object({
  zone: z.preprocess(
    (v) => (typeof v === 'string' && ZONE_RE.test(v) ? Number(v) : 'all'),
    z.union([z.literal('all'), z.number().int()]),
  ),
  lang: z.preprocess((v) => (typeof v === 'string' && LANG_RE.test(v) ? v : 'uk'), z.string()),
  theme: z.enum(WIDGET_THEMES).catch('light'),
});
export type WidgetQuery = z.infer<typeof widgetQuerySchema>;

export type WidgetOriginResult = { ok: true; origin: string } | { ok: false };

/**
 * One allowed site: `https://host` or `https://*.host` (the scheme may be left out). The host passes
 * the SAME rules as the allowlist of the board block (ADR 0029): punycode, no port, no IP, no
 * private name, no public suffix, never one of our hosts. The result is rebuilt from the parsed
 * host, so nothing of the raw text can reach the `frame-ancestors` header.
 */
export function normalizeWidgetOrigin(
  raw: string,
  own: readonly string[],
  rules: DomainRules,
): WidgetOriginResult {
  const host = raw
    .trim()
    .replace(/^https:\/\//i, '')
    .replace(/\/$/, '');
  const r = normalizeAllowEntry(host, own, rules);
  return r.ok ? { ok: true, origin: `https://${r.entry}` } : { ok: false };
}

export function parseWidgetOrigins(
  list: readonly string[],
  own: readonly string[],
  rules: DomainRules,
): { origins: string[]; invalid: string[] } {
  const origins: string[] = [];
  const invalid: string[] = [];
  for (const raw of list) {
    const r = normalizeWidgetOrigin(raw, own, rules);
    if (!r.ok) invalid.push(raw);
    else if (!origins.includes(r.origin)) origins.push(r.origin);
  }
  return { origins, invalid };
}

const label = z.string().trim().max(WIDGET_LIMITS.label);
const origins = z.array(z.string().max(300)).max(WIDGET_LIMITS.origins);
const branchId = z.string().min(1).max(64).nullable();

export const widgetKeyCreateSchema = z.strictObject({
  label: label.default(''),
  branchId: branchId.default(null),
  allowedOrigins: origins.default([]),
  /** The clinic confirms that the doctors agreed to their names being published on the internet. */
  consent: z.boolean().default(false),
});
export const widgetKeyUpdateSchema = z
  .strictObject({ label, branchId, allowedOrigins: origins })
  .partial();
export type WidgetKeyCreate = z.input<typeof widgetKeyCreateSchema>;
export type WidgetKeyUpdate = z.infer<typeof widgetKeyUpdateSchema>;

export const widgetKeyViewSchema = z.object({
  id: z.string(),
  publicKey: z.string(),
  label: z.string(),
  branchId: z.string().nullable(),
  allowedOrigins: z.array(z.string()),
  createdAt: z.string(),
  lastSeenAt: z.string().nullable(),
});
export type WidgetKeyView = z.infer<typeof widgetKeyViewSchema>;

/** Everything the cabinet tab needs in one answer. */
export const widgetSettingsSchema = z.object({
  /** Origin of the snippets (`PUBLIC_URL`); null = not configured. */
  origin: z.string().nullable(),
  keys: z.array(widgetKeyViewSchema),
  branches: z.array(z.object({ id: z.string(), name: z.string() })),
  floors: z.array(
    z.object({ number: z.number().int(), name: z.string(), branchId: z.string().nullable() }),
  ),
  languages: z.array(z.object({ code: z.string(), name: z.string() })),
});
export type WidgetSettings = z.infer<typeof widgetSettingsSchema>;

/** The public data of the widget. Strict on purpose: a new field must be a conscious decision. */
export const widgetDataSchema = z.strictObject({
  /** The brand colour of the clinic; the title bar is painted with it, as on the board. */
  brandColor: z.string().regex(HEX_COLOR_RE).optional(),
  organization: z.string(),
  lang: z.string(),
  /** `YYYY-MM-DD` (Kyiv) of the last change of the schedule; null when it is empty. */
  updated: z.string().nullable(),
  /** Access suspended: the last schedule is shown with a warning line. */
  stale: z.boolean(),
  floors: z.array(
    z.strictObject({
      number: z.number().int().nullable(),
      name: z.string(),
      doctors: z.array(
        z.strictObject({
          spec: z.string(),
          name: z.string(),
          cabinet: z.string(),
          hours: z.array(z.string()).length(5),
          off: z.boolean(),
        }),
      ),
    }),
  ),
  /** Board interface strings of the chosen language. */
  strings: z.record(z.string(), z.string()),
});
export type WidgetData = z.infer<typeof widgetDataSchema>;

export interface SnippetInput {
  origin: string;
  key: string;
  zone: string;
  lang: string;
  theme: WidgetTheme;
}

const attr = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The two pieces of HTML the clinic copies to its site. */
export function widgetSnippets({ origin, key, zone, lang, theme }: SnippetInput) {
  const query = new URLSearchParams({ zone, lang, theme }).toString();
  const title = lang === 'en' ? 'Doctors’ schedule' : 'Розклад лікарів';
  return {
    script: `<script src="${attr(origin)}/widget.js" data-key="${attr(key)}" data-zone="${attr(zone)}" data-lang="${attr(lang)}" data-theme="${attr(theme)}" async></script>`,
    iframe: `<iframe src="${attr(`${origin}/widget/${key}?${query}`)}" title="${title}" sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer" loading="lazy" width="100%" height="${WIDGET_LIMITS.plainHeight}" style="border:0"></iframe>`,
  };
}
