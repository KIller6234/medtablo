import {
  floorListResponseSchema,
  floorSchema,
  type Floor,
  type FloorCreate,
  type FloorPatch,
} from '@medtablo/shared';
import { request } from './client.js';

/**
 * `{ branch: false }` lists the floors of the whole clinic (no active branch is sent): for what is
 * a setting of the clinic, not of one branch (the ticker zones, the screens, ADR 0030).
 */
export async function listFloors(
  signal?: AbortSignal,
  options: { branch?: boolean } = {},
): Promise<Floor[]> {
  const res = await request('GET', '/api/floors', {
    schema: floorListResponseSchema,
    ...(options.branch === false ? { allBranches: true } : {}),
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
