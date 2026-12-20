import {
  screenBulkResponseSchema,
  screenGroupListResponseSchema,
  screenGroupSchema,
  type ScreenGroupList,
  screenListResponseSchema,
  screenPairPreviewResponseSchema,
  screenSchema,
  type Screen,
  type ScreenListResponse,
  type ScreenPair,
  type ScreenPairPreview,
  type ScreenPatch,
} from '@medtablo/shared';
import { request } from './client.js';

export const listScreens = (signal?: AbortSignal): Promise<ScreenListResponse> =>
  request('GET', '/api/screens', {
    schema: screenListResponseSchema,
    ...(signal ? { signal } : {}),
  });

export const previewPair = (code: string): Promise<ScreenPairPreview> =>
  request('POST', '/api/screens/pair/preview', {
    body: { code },
    schema: screenPairPreviewResponseSchema,
  });

export const pairScreen = (body: ScreenPair): Promise<Screen> =>
  request('POST', '/api/screens/pair', { body, schema: screenSchema });

export const updateScreen = (id: string, body: ScreenPatch): Promise<Screen> =>
  request('PATCH', `/api/screens/${encodeURIComponent(id)}`, { body, schema: screenSchema });

/** Resets the device token; the row stays (name, floor). Administrator or owner only. */
export const unpairScreen = (id: string): Promise<Screen> =>
  request('POST', `/api/screens/${encodeURIComponent(id)}/unpair`, { schema: screenSchema });

export const deleteScreen = (id: string): Promise<void> =>
  request('DELETE', `/api/screens/${encodeURIComponent(id)}`);

export const listScreenGroups = (signal?: AbortSignal): Promise<ScreenGroupList> =>
  request('GET', '/api/screen-groups', {
    schema: screenGroupListResponseSchema,
    ...(signal ? { signal } : {}),
  });

export const createScreenGroup = (name: string) =>
  request('POST', '/api/screen-groups', { body: { name }, schema: screenGroupSchema });

export const renameScreenGroup = (id: string, name: string) =>
  request('PATCH', `/api/screen-groups/${encodeURIComponent(id)}`, {
    body: { name },
    schema: screenGroupSchema,
  });

export const deleteScreenGroup = (id: string): Promise<void> =>
  request('DELETE', `/api/screen-groups/${encodeURIComponent(id)}`);

/** All the listed screens or none. */
const bulk = (action: 'floor' | 'group' | 'unpair', body: object) =>
  request('POST', `/api/screens/bulk/${action}`, { body, schema: screenBulkResponseSchema });

export const moveScreens = (ids: string[], floorId: string | null) =>
  bulk('floor', { ids, floorId });
export const groupScreens = (ids: string[], groupId: string | null) =>
  bulk('group', { ids, groupId });
export const unpairScreens = (ids: string[]) => bulk('unpair', { ids });
