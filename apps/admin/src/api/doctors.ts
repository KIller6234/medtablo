import {
  doctorListResponseSchema,
  doctorSchema,
  floorListResponseSchema,
  type Doctor,
  type DoctorCreate,
  type DoctorPatch,
  type Floor,
} from '@medtablo/shared';
import { request } from './client.js';

export interface DoctorQuery {
  floorId?: string;
  q?: string;
}

export async function listDoctors(query: DoctorQuery, signal?: AbortSignal): Promise<Doctor[]> {
  const params = new URLSearchParams();
  if (query.floorId) params.set('floorId', query.floorId);
  if (query.q) params.set('q', query.q);
  const qs = params.toString();
  const res = await request('GET', `/api/doctors${qs ? `?${qs}` : ''}`, {
    schema: doctorListResponseSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export const createDoctor = (body: DoctorCreate): Promise<Doctor> =>
  request('POST', '/api/doctors', { body, schema: doctorSchema });

export const updateDoctor = (id: string, body: DoctorPatch): Promise<Doctor> =>
  request('PATCH', `/api/doctors/${encodeURIComponent(id)}`, { body, schema: doctorSchema });

export const deleteDoctor = (id: string): Promise<void> =>
  request('DELETE', `/api/doctors/${encodeURIComponent(id)}`);

export const reorderDoctors = (floorId: string, ids: string[]): Promise<void> =>
  request('POST', '/api/doctors/reorder', { body: { floorId, ids } });

export async function listFloors(signal?: AbortSignal): Promise<Floor[]> {
  const res = await request('GET', '/api/floors', {
    schema: floorListResponseSchema,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}
