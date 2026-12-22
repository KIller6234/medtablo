// СА-12 (ADR 0048): the settings of the platform. A secret is never in an answer: `set` only.
import { z } from 'zod';
import { request } from './client.js';

const itemSchema = z.object({
  key: z.string(),
  group: z.enum(['seller', 'mail', 'payment', 'external']),
  secret: z.boolean(),
  set: z.boolean(),
  value: z.string().optional(),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable(),
  unreadable: z.boolean().optional(),
  envSet: z.boolean().optional(),
});
const listSchema = z.object({
  items: z.array(itemSchema),
  canEdit: z.boolean(),
  secretsAvailable: z.boolean(),
  mailReady: z.boolean(),
  mailStatus: z.object({
    state: z.enum(['env', 'platform', 'failed']),
    code: z.string().optional(),
  }),
});
const testMailSchema = z.object({
  delivery: z.enum(['sent', 'failed', 'not_configured']),
  code: z.string().optional(),
});

export type SettingItem = z.infer<typeof itemSchema>;
export type SettingsData = z.infer<typeof listSchema>;
export type TestMailResult = z.infer<typeof testMailSchema>;

const PATH = '/api/platform/settings';

export const getSettings = (signal: AbortSignal) =>
  request('GET', PATH, { schema: listSchema, signal });

/** Open keys of one group; a null clears the key. */
export const saveOpen = (values: Record<string, string | null>, reason: string) =>
  request('PATCH', PATH, { body: { values, reason }, schema: listSchema });

export const saveSecret = (key: string, value: string, reason: string) =>
  request('PUT', `${PATH}/${encodeURIComponent(key)}`, {
    body: { value, reason },
    schema: listSchema,
  });

export const clearSetting = (key: string, reason: string) =>
  request('DELETE', `${PATH}/${encodeURIComponent(key)}`, {
    body: { reason },
    schema: listSchema,
  });

export const sendTestMail = () =>
  request('POST', `${PATH}/test-mail`, { body: {}, schema: testMailSchema });
