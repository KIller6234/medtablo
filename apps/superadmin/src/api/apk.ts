// Android OTA releases (server: apps/server/src/platform/apk).
import { z } from 'zod';
import { t } from '../i18n/uk.js';
import { request } from './client.js';
import { ApiError } from './errors.js';
import { withStepUp } from './stepUp.js';

const releaseSchema = z.object({
  id: z.string(),
  versionName: z.string(),
  versionCode: z.number(),
  sha256: z.string(),
  sizeBytes: z.number(),
  mandatory: z.boolean(),
  rolloutPercent: z.number(),
  notes: z.string(),
  publishedAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type Release = z.infer<typeof releaseSchema>;

const listSchema = z.object({
  canEdit: z.boolean(),
  enabled: z.boolean(),
  items: z.array(releaseSchema),
});

export const listReleases = (signal: AbortSignal) =>
  request('GET', '/api/platform/apk/releases', { schema: listSchema, signal });

export const revokeRelease = (id: string, reason: string) =>
  request('POST', `/api/platform/apk/releases/${encodeURIComponent(id)}/revoke`, {
    body: { reason },
    schema: releaseSchema,
  });

export const changeRelease = (
  id: string,
  change: { mandatory?: boolean; rolloutPercent?: number; reason: string },
) =>
  request('PATCH', `/api/platform/apk/releases/${encodeURIComponent(id)}`, {
    body: change,
    schema: releaseSchema,
  });

export interface UploadMeta {
  versionName: string;
  versionCode: number;
  mandatory: boolean;
  rolloutPercent: number;
  notes: string;
  reason: string;
}

const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

/** Base64url of the UTF-8 JSON: the header carries the metadata, so it stays out of any address. */
const metaHeader = (meta: UploadMeta): string => {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** The file goes as the raw body (the server has no multipart parser), the metadata in a header. */
export const uploadRelease = (file: File, meta: UploadMeta): Promise<Release> =>
  withStepUp(() => uploadOnce(file, meta));

async function uploadOnce(file: File, meta: UploadMeta): Promise<Release> {
  let res: Response;
  try {
    res = await fetch('/api/platform/apk/releases', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        Accept: 'application/json',
        'X-Apk-Meta': metaHeader(meta),
      },
      body: file,
    });
  } catch {
    throw new ApiError(0, 'network', t('common.network'));
  }
  if (!res.ok) {
    const parsed = errorSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new ApiError(res.status, 'unknown', t('common.error'));
    const { code, message } = parsed.data.error;
    const forbidden = res.status === 403 && code !== 'step_up_required';
    throw new ApiError(res.status, code, forbidden ? t('common.forbidden') : message);
  }
  return releaseSchema.parse(await res.json());
}
