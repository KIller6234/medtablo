import {
  offlineNotifyViewSchema,
  type OfflineNotifyInput,
  type OfflineNotifyView,
} from '@medtablo/shared';
import { request } from './client.js';

export const getOfflineNotify = (signal?: AbortSignal): Promise<OfflineNotifyView> =>
  request('GET', '/api/offline-notify', {
    schema: offlineNotifyViewSchema,
    ...(signal ? { signal } : {}),
  });

export const saveOfflineNotify = (body: OfflineNotifyInput): Promise<void> =>
  request('PUT', '/api/offline-notify', { body });
