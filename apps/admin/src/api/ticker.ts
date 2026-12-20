import {
  tickerSchema,
  tickerViewSchema,
  type Ticker,
  type TickerUpdate,
  type TickerView,
} from '@medtablo/shared';
import { request } from './client.js';

export const getTicker = (signal?: AbortSignal): Promise<TickerView> =>
  request('GET', '/api/settings/ticker', {
    schema: tickerViewSchema,
    ...(signal ? { signal } : {}),
  });

export const saveTicker = (body: TickerUpdate): Promise<Ticker> =>
  request('PUT', '/api/settings/ticker', { body, schema: tickerSchema });
