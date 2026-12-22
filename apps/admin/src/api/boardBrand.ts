import { boardBrandSchema, type BoardBrand, type BoardBrandUpdate } from '@medtablo/shared';
import { request } from './client.js';

const URL = '/api/organization/board-brand';

export const getBoardBrand = (signal?: AbortSignal): Promise<BoardBrand> =>
  request('GET', URL, { schema: boardBrandSchema, ...(signal ? { signal } : {}) });

export const saveBoardBrand = (body: BoardBrandUpdate): Promise<BoardBrand> =>
  request('PUT', URL, { body, schema: boardBrandSchema });

export const uploadBackground = (file: Blob): Promise<BoardBrand> =>
  request('PUT', `${URL}/background`, { file, schema: boardBrandSchema });

export const deleteBackground = (): Promise<BoardBrand> =>
  request('DELETE', `${URL}/background`, { schema: boardBrandSchema });
