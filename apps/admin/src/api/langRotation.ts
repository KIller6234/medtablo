import {
  langRotationViewSchema,
  type LangRotationUpdate,
  type LangRotationView,
} from '@medtablo/shared';
import { request } from './client.js';

export const getLangRotation = (signal?: AbortSignal): Promise<LangRotationView> =>
  request('GET', '/api/settings/lang-rotation', {
    schema: langRotationViewSchema,
    ...(signal ? { signal } : {}),
  });

export const saveLangRotation = (body: LangRotationUpdate): Promise<LangRotationView> =>
  request('PUT', '/api/settings/lang-rotation', { body, schema: langRotationViewSchema });
