import {
  floorListResponseSchema,
  floorSchema,
  type Floor,
  type FloorCreate,
  type FloorPatch,
} from '@medtablo/shared';
import { request } from './client.js';

export async function listFloors(signal?: AbortSignal): Promise<Floor[]> {
  const res = await request('GET', '/api/floors', {
    schema: floorListResponseSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export const createFloor = (body: FloorCreate): Promise<Floor> =>
  request('POST', '/api/floors', { body, schema: floorSchema });

export const updateFloor = (id: string, body: FloorPatch): Promise<Floor> =>
  request('PATCH', `/api/floors/${encodeURIComponent(id)}`, { body, schema: floorSchema });

export const deleteFloor = (id: string): Promise<void> =>
  request('DELETE', `/api/floors/${encodeURIComponent(id)}`);
