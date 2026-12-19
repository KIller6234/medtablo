import { embedSettingsSchema, type EmbedSettings, type EmbedUpdate } from '@medtablo/shared';
import { request } from './client.js';

export const getEmbed = (signal?: AbortSignal): Promise<EmbedSettings> =>
  request('GET', '/api/settings/embed', {
    schema: embedSettingsSchema,
    ...(signal ? { signal } : {}),
  });

export const saveEmbed = (body: EmbedUpdate): Promise<EmbedSettings> =>
  request('PUT', '/api/settings/embed', { body, schema: embedSettingsSchema });

/** The server checks the SAVED address (never one from the request). */
export const probeEmbed = (): Promise<EmbedSettings> =>
  request('POST', '/api/settings/embed/probe', { schema: embedSettingsSchema });
