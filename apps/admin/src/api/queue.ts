import {
  queueCheckViewSchema,
  queueSettingsViewSchema,
  queueStatusViewSchema,
  type QueueCheckView,
  type QueueSettingsView,
  type QueueSettingsWrite,
  type QueueStatusView,
} from '@medtablo/shared';
import { request } from './client.js';

export const getQueueSettings = (signal?: AbortSignal): Promise<QueueSettingsView> =>
  request('GET', '/api/settings/queue', {
    schema: queueSettingsViewSchema,
    ...(signal ? { signal } : {}),
  });

export const saveQueueSettings = (body: QueueSettingsWrite): Promise<QueueSettingsView> =>
  request('PUT', '/api/settings/queue', { body, schema: queueSettingsViewSchema });

export const getQueueStatus = (signal?: AbortSignal): Promise<QueueStatusView> =>
  request('GET', '/api/settings/queue/status', {
    schema: queueStatusViewSchema,
    ...(signal ? { signal } : {}),
  });

export const postQueueCheck = (): Promise<QueueCheckView> =>
  request('POST', '/api/settings/queue/check', { schema: queueCheckViewSchema });
