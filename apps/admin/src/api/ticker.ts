import { tickerSchema, type Ticker } from '@medtablo/shared';
import { request } from './client.js';

export const getTicker = (signal?: AbortSignal): Promise<Ticker> =>
  request('GET', '/api/settings/ticker', { schema: tickerSchema, ...(signal ? { signal } : {}) });

export const saveTicker = (body: Ticker): Promise<Ticker> =>
  request('PUT', '/api/settings/ticker', { body, schema: tickerSchema });
