import { appearanceSchema, type Appearance } from '@medtablo/shared';
import { request } from './client.js';

export const getAppearance = (signal?: AbortSignal): Promise<Appearance> =>
  request('GET', '/api/appearance', {
    schema: appearanceSchema,
    ...(signal ? { signal } : {}),
  });

export const saveAppearance = (body: Appearance): Promise<Appearance> =>
  request('PUT', '/api/appearance', { body, schema: appearanceSchema });
