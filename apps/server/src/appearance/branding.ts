// Branding of an organization (СА-17, ADR 0019): the two text fields and the address of the branded
// sign-in page. The logo is OrganizationLogo (logo/).
import { nfc, ORGANIZATION_LIMITS, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from '@medtablo/shared';
import { z } from 'zod';

const displayName = nfc(
  z
    .string()
    .trim()
    .max(ORGANIZATION_LIMITS.name, `Не більше ${ORGANIZATION_LIMITS.name} символів`)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
);
const brandColor = z
  .string()
  .trim()
  .regex(/^(#[0-9a-fA-F]{6})?$/, 'Колір у форматі #rrggbb')
  .transform((v) => v.toLowerCase());

/** Both fields are always sent; an empty string or null clears one. */
export const brandingFields = {
  displayName: displayName.nullable().transform((v) => v || null),
  brandColor: brandColor.nullable().transform((v) => v || null),
};
export const brandingSchema = z.object(brandingFields).strict();
export const BRANDING_SELECT = { displayName: true, brandColor: true } as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The filter of `/organization/<uuid|slug>`; null when the text can be neither. Deleted ones never match. */
export function clinicWhere(address: string) {
  const key = address.toLowerCase();
  if (UUID_RE.test(key)) return { uuid: key, deletedAt: null };
  if (key.length >= 3 && key.length <= 63 && SLUG_RE.test(key)) {
    return { slug: key, deletedAt: null };
  }
  return null;
}
