import { logoUrlSchema } from '@medtablo/shared';
import { z } from 'zod';
import { request } from './client.js';

const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/)
  .nullable();
const brandingSchema = z.object({ displayName: z.string().nullable(), brandColor: color });
export type Branding = z.infer<typeof brandingSchema>;

const publicSchema = z.object({
  name: z.string().nullable(),
  logoUrl: logoUrlSchema.nullable(),
  color,
  /** Plain footer text of the sign-in page (P2.14); older servers send none. */
  footer: z.string().nullable().catch(null),
});
export type PublicBranding = z.infer<typeof publicSchema>;

const OWN = '/api/organization/branding';

export const getBranding = (signal?: AbortSignal) =>
  request('GET', OWN, { schema: brandingSchema, ...(signal ? { signal } : {}) });
export const saveBranding = (body: Branding) =>
  request('PUT', OWN, { body, schema: brandingSchema });

/** What the sign-in page of a clinic shows; all nulls for an unknown address. */
export const publicBranding = (key: string, signal: AbortSignal) =>
  request('GET', `/api/public/branding/${encodeURIComponent(key)}`, {
    schema: publicSchema,
    signal,
  });
