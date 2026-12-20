import {
  apiKeyIssuedSchema,
  apiKeySettingsSchema,
  type ApiKeyCreate,
  type ApiKeyIssued,
  type ApiKeySettings,
} from '@medtablo/shared';
import { request } from './client.js';

const one = (id: string) => `/api/api-keys/${encodeURIComponent(id)}`;

export const getApiKeys = (signal?: AbortSignal): Promise<ApiKeySettings> =>
  request('GET', '/api/api-keys', {
    schema: apiKeySettingsSchema,
    ...(signal ? { signal } : {}),
  });

export const createApiKey = (body: ApiKeyCreate): Promise<ApiKeyIssued> =>
  request('POST', '/api/api-keys', { body, schema: apiKeyIssuedSchema });

export const regenerateApiKey = (id: string): Promise<ApiKeyIssued> =>
  request('POST', `${one(id)}/regenerate`, { schema: apiKeyIssuedSchema });

export const revokeApiKey = (id: string): Promise<void> => request('DELETE', one(id));
