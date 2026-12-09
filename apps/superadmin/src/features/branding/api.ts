// The branding of a client (server: apps/server/src/platform/branding).
import { z } from 'zod';
import { request } from '../../api/client.js';

// The superadmin does not depend on @medtablo/shared: the limits repeat schemas/logo.ts and are only
// a quick answer, the server decides.
export const ACCEPT: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const MAX_BYTES = 1024 * 1024;

const brandingSchema = z.object({
  displayName: z.string().nullable(),
  brandColor: z.string().nullable(),
  logo: z.object({ url: z.string().startsWith('/api/player/logo/') }).nullable(),
});
export type Branding = z.infer<typeof brandingSchema>;

const one = (id: string) => `/api/platform/clients/${encodeURIComponent(id)}`;

export const getBranding = (id: string, signal: AbortSignal) =>
  request('GET', `${one(id)}/branding`, { schema: brandingSchema, signal });
export const saveBranding = (
  id: string,
  body: { displayName: string | null; brandColor: string | null; reason: string },
) => request('PATCH', `${one(id)}/branding`, { body });
/** `data`: the file in base64, or null to remove the logo. */
export const saveLogo = (id: string, body: { data: string | null; reason: string }) =>
  request('PUT', `${one(id)}/logo`, { body });
