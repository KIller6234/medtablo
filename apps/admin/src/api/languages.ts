import {
  languageListItemSchema,
  localeExportSchema,
  localeImportCommitSchema,
  localeImportPreviewSchema,
  type LocaleImportRequest,
  languageListResponseSchema,
  type LanguageCreate,
  type LanguageListItem,
  type LanguageUpdate,
  type StringsPatch,
  type TranslationsPatchInput,
} from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const text = z.record(z.string(), z.string());
const own = z.record(z.string(), z.string().optional());

export const stringsViewSchema = z.object({
  code: z.string(),
  name: z.string(),
  builtin: z.boolean(),
  /** The language's own overrides (a built-in language holds only differences from its defaults). */
  own: text,
  /** The organization's effective Ukrainian source text per key. */
  base: text,
});
export type StringsView = z.infer<typeof stringsViewSchema>;

export const stringsSavedSchema = z.object({ changed: z.number().int(), own: text });
export type StringsSaved = z.infer<typeof stringsSavedSchema>;

export const doctorRowSchema = z.object({
  id: z.string(),
  floorNumber: z.number().int().nullable(),
  base: z.object({ spec: z.string(), name: z.string(), note: z.string() }),
  own,
});
export const floorRowSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  base: z.object({ name: z.string(), shelter: z.string() }),
  own,
});
export const translationsViewSchema = z.object({
  doctors: z.array(doctorRowSchema),
  floors: z.array(floorRowSchema),
  organization: z.object({
    base: z.object({ name: z.string(), subtitle: z.string() }),
    own,
  }),
});
export type DoctorRow = z.infer<typeof doctorRowSchema>;
export type FloorRow = z.infer<typeof floorRowSchema>;
export type TranslationsView = z.infer<typeof translationsViewSchema>;

export const translationsSavedSchema = z.object({
  changed: z.number().int(),
  doctors: z.number().int(),
  floors: z.number().int(),
  organization: z.number().int(),
});
export type TranslationsSaved = z.infer<typeof translationsSavedSchema>;

const enc = encodeURIComponent;

export async function listLanguages(signal?: AbortSignal): Promise<LanguageListItem[]> {
  const res = await request('GET', '/api/languages', {
    schema: languageListResponseSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export const createLanguage = (body: LanguageCreate): Promise<LanguageListItem> =>
  request('POST', '/api/languages', { body, schema: languageListItemSchema });

export const updateLanguage = (code: string, body: LanguageUpdate): Promise<LanguageListItem> =>
  request('PATCH', `/api/languages/${enc(code)}`, { body, schema: languageListItemSchema });

export const deleteLanguage = (code: string): Promise<void> =>
  request('DELETE', `/api/languages/${enc(code)}`);

export const getStrings = (code: string, signal?: AbortSignal): Promise<StringsView> =>
  request('GET', `/api/languages/${enc(code)}/strings`, {
    schema: stringsViewSchema,
    ...(signal ? { signal } : {}),
  });

export const patchStrings = (code: string, body: StringsPatch): Promise<StringsSaved> =>
  request('PATCH', `/api/languages/${enc(code)}/strings`, { body, schema: stringsSavedSchema });

export const getTranslations = (code: string, signal?: AbortSignal): Promise<TranslationsView> =>
  request('GET', `/api/languages/${enc(code)}/translations`, {
    schema: translationsViewSchema,
    ...(signal ? { signal } : {}),
  });

export const patchTranslations = (
  code: string,
  body: TranslationsPatchInput,
): Promise<TranslationsSaved> =>
  request('PATCH', `/api/languages/${enc(code)}/translations`, {
    body,
    schema: translationsSavedSchema,
  });

export const exportLanguageFiles = (code: string, signal?: AbortSignal) =>
  request('GET', `/api/languages/${enc(code)}/export`, {
    schema: localeExportSchema,
    ...(signal ? { signal } : {}),
  });

export const previewLocaleImport = (body: LocaleImportRequest) =>
  request('POST', '/api/languages/import/preview', { body, schema: localeImportPreviewSchema });

export const commitLocaleImport = (body: LocaleImportRequest) =>
  request('POST', '/api/languages/import/commit', { body, schema: localeImportCommitSchema });
