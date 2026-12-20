import { z } from 'zod';
import { nfc, UNSAFE_TEXT_ERROR, UNSAFE_TEXT_RE } from './text.js';

/** Field limits shared by the schema, the admin inputs and the error texts. */
export const FLOOR_LIMITS = {
  name: 80,
  /** Shelter address/description: read by people during an air-raid alert. */
  shelter: 500,
  /** Lines in the shelter text (the alert screen has limited room). */
  shelterLines: 6,
  /** Floors per organization (a sanity cap). */
  perOrganization: 100,
  /** Floor number range (also the Excel import range). */
  floorMin: -99,
  floorMax: 999,
} as const;

export const FLOOR_NUMBER_ERROR = `Номер поверху: ціле число від ${FLOOR_LIMITS.floorMin} до ${FLOOR_LIMITS.floorMax}`;
export const SHELTER_LINES_ERROR = `Не більше ${FLOOR_LIMITS.shelterLines} рядків`;

/** Floor as the admin API returns it; `doctors`/`screens` are the references that block deletion. */
export const floorSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  name: z.string(),
  shelter: z.string(),
  doctors: z.number().int().min(0),
  screens: z.number().int().min(0),
  /** Who and when last changed the shelter (from the journal); null = never or unknown (R1.7). */
  shelterChanged: z.object({ by: z.string(), at: z.string() }).nullable().optional(),
});
export type Floor = z.infer<typeof floorSchema>;

export const floorListResponseSchema = z.object({
  items: z.array(floorSchema),
  /** `false` with `scope=all`: the account is limited to branches (КК-6). */
  allFloorsAllowed: z.boolean().optional(),
});
export type FloorListResponse = z.infer<typeof floorListResponseSchema>;

const number = z
  .number(FLOOR_NUMBER_ERROR)
  .int(FLOOR_NUMBER_ERROR)
  .min(FLOOR_LIMITS.floorMin, FLOOR_NUMBER_ERROR)
  .max(FLOOR_LIMITS.floorMax, FLOOR_NUMBER_ERROR);

/** Single-line floor text (name), also the shape of a translated name. */
export const floorNameText = nfc(
  z
    .string()
    .trim()
    .max(FLOOR_LIMITS.name)
    .refine((v) => !UNSAFE_TEXT_RE.test(v), { message: UNSAFE_TEXT_ERROR }),
);

/** Multi-line text: CRLF becomes LF, line feeds are allowed, every other control/format char is not. */
export const shelterText = z
  .string()
  .transform((v) => v.normalize('NFC').replace(/\r\n?/g, '\n').trim())
  .pipe(
    z
      .string()
      .max(FLOOR_LIMITS.shelter)
      .refine((v) => !UNSAFE_TEXT_RE.test(v.replace(/\n/g, '')), { message: UNSAFE_TEXT_ERROR })
      .refine((v) => v.split('\n').length <= FLOOR_LIMITS.shelterLines, {
        message: SHELTER_LINES_ERROR,
      }),
  );

/** Only known fields: `translations` and `organizationId` are rejected (translations arrive in 4.3). */
export const floorCreateSchema = z
  .object({ number, name: floorNameText.default(''), shelter: shelterText.default('') })
  .strict();
export type FloorCreate = z.input<typeof floorCreateSchema>;

export const floorPatchSchema = z
  .object({ number, name: floorNameText, shelter: shelterText })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'Немає полів для зміни' });
export type FloorPatch = z.input<typeof floorPatchSchema>;
