// Board branding (P2.14, ADR 0045), the EDITING side (cabinet and server; the board does not load this file, see board-brand.ts): the background of the board (a colour OR a picture) and a short
// footer text. The picture is stored like the logo (ADR 0016, 0020); the veil over it is what keeps
// the text readable, and its lowest strength is computed from the palettes (see `BG_DIM_MIN`).
import { z } from 'zod';
import { PALETTES } from '../appearance/palettes.js';
import { contrastRatio, HEX_COLOR_RE, luminance } from '../appearance/contrast.js';
import { THEME_IDS } from './appearance.js';
import { logoUrlSchema } from './logo.js';
import { hasForeignContact } from './contact.js';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

export const BOARD_BRAND_LIMITS = {
  footerMax: 120,
  /** The background picture: the longer side after scaling, and the stored size (the service worker caches it). */
  imageMaxSide: 1920,
  imageMaxStoredBytes: 512 * 1024,
} as const;

/** The WCAG AA ratio for normal text. */
export const AA_RATIO = 4.5;

/** Text over a veiled picture is checked against the colours of the board that sit directly on the background. */
export const BG_TEXT_KEYS = ['text', 'mute'] as const;

const mixChannel = (veil: number, alpha: number, p: number) =>
  Math.round(alpha * veil + (1 - alpha) * p);
const toHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** `veil` at strength `alpha` (0..1) over a pixel of grey level `p` (browser compositing in sRGB). */
function over(veil: string, alpha: number, p: number): string {
  const n = parseInt(veil.slice(1), 16);
  return toHex(
    mixChannel((n >> 16) & 255, alpha, p),
    mixChannel((n >> 8) & 255, alpha, p),
    mixChannel(n & 255, alpha, p),
  );
}

/**
 * The lowest contrast `text` can have on `veil` laid over ANY picture at strength `alpha` (0..1).
 * Whatever lies under the veil, the result colour is between "veil over black" and "veil over white";
 * the worst pixel is the one nearest to the text in lightness (inside that range the contrast is 1).
 */
export function worstContrastOverPicture(text: string, veil: string, alpha: number): number {
  const dark = over(veil, alpha, 0);
  const light = over(veil, alpha, 255);
  const lt = luminance(text);
  if (lt >= luminance(dark) && lt <= luminance(light)) return 1;
  return Math.min(contrastRatio(text, dark), contrastRatio(text, light));
}

/** Strength of the veil in per cent. The floor is the lowest value at which every theme stays AA. */
export function minDim(): number {
  for (let dim = 0; dim <= 100; dim++) {
    const ok = THEME_IDS.every((id) =>
      BG_TEXT_KEYS.every(
        (k) => worstContrastOverPicture(PALETTES[id][k], PALETTES[id].bg, dim / 100) >= AA_RATIO,
      ),
    );
    if (ok) return dim;
  }
  return 100;
}
export const BG_DIM_MIN = /* @__PURE__ */ minDim();
export const BG_DIM_MAX = 95;
export const BG_DIM_DEFAULT = Math.min(BG_DIM_MAX, Math.max(BG_DIM_MIN, 85));

const hexColor = z
  .string()
  .trim()
  .regex(HEX_COLOR_RE, 'Колір у форматі #rrggbb')
  .transform((v) => v.toLowerCase());

/**
 * Plain text only: no markup and no addresses (nothing on the board is a link). The footer is also
 * public on the sign-in page, so it follows the mail rules too: no e-mail, domain or phone (phishing).
 */
const NO_MARKUP_RE = /[<>]|:\/\/|\bwww\.|\b(?:mailto|javascript|data):/i;
export const FOOTER_NO_MARKUP_ERROR =
  'Лише простий текст: без посилань, HTML, адрес пошти, назв сайтів і телефонів';
const footerText = nfc(
  z
    .string()
    .trim()
    .max(BOARD_BRAND_LIMITS.footerMax, `Не більше ${BOARD_BRAND_LIMITS.footerMax} символів`)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR })
    .refine((v) => !NO_MARKUP_RE.test(v) && !hasForeignContact(v), {
      message: FOOTER_NO_MARKUP_ERROR,
    }),
);

/** PUT body: always the whole of it. A colour clears the picture (a colour OR a picture). */
export const boardBrandUpdateSchema = z
  .object({
    bgColor: hexColor.nullable(),
    dim: z.number().int().min(BG_DIM_MIN).max(BG_DIM_MAX),
    footerUk: footerText.transform((v) => v || null),
    footerEn: footerText.transform((v) => v || null),
  })
  .strict();
export type BoardBrandUpdate = z.input<typeof boardBrandUpdateSchema>;

const backgroundImageSchema = z.object({
  url: logoUrlSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  bytes: z.number().int().positive(),
  updatedAt: z.string(),
});

/** What the cabinet reads (never the bytes). */
export const boardBrandSchema = z.object({
  bgColor: z.string().regex(HEX_COLOR_RE).nullable(),
  image: backgroundImageSchema.nullable(),
  dim: z.number().int(),
  footerUk: z.string().nullable(),
  footerEn: z.string().nullable(),
});
export type BoardBrand = z.infer<typeof boardBrandSchema>;
