import {
  floorListResponseSchema,
  floorSchema,
  type Floor,
  type FloorCreate,
  type FloorPatch,
} from '@medtablo/shared';
import { request } from './client.js';

/** For the screens panel: the floors of every visible branch and whether "all floors" is offered. */
export async function listScreenFloors(
  signal?: AbortSignal,
): Promise<{ items: Floor[]; allFloorsAllowed: boolean }> {
  const res = await request('GET', '/api/floors?scope=all', {
    schema: floorListResponseSchema,
    allBranches: true,
    ...(signal ? { signal } : {}),
  });
  return { items: res.items, allFloorsAllowed: res.allFloorsAllowed !== false };
}

/**
 * `{ branch: false }` lists the floors of every branch the user may see (no active branch): for what is
 * a setting of the clinic, not of one branch (the ticker zones, the screens, ADR 0030).
 */
export async function listFloors(
  signal?: AbortSignal,
  options: { branch?: boolean } = {},
): Promise<Floor[]> {
  const whole = options.branch === false;
  const res = await request('GET', whole ? '/api/floors?scope=all' : '/api/floors', {
    schema: floorListResponseSchema,
    ...(whole ? { allBranches: true } : {}),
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
