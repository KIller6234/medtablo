import {
  widgetKeyViewSchema,
  widgetSettingsSchema,
  type WidgetKeyCreate,
  type WidgetKeyUpdate,
  type WidgetKeyView,
  type WidgetSettings,
} from '@medtablo/shared';
import { request } from './client.js';

const one = (id: string) => `/api/widget-keys/${encodeURIComponent(id)}`;

export const getWidget = (signal?: AbortSignal): Promise<WidgetSettings> =>
  request('GET', '/api/widget-keys', {
    schema: widgetSettingsSchema,
    ...(signal ? { signal } : {}),
  });

export const createWidgetKey = (body: WidgetKeyCreate): Promise<WidgetKeyView> =>
  request('POST', '/api/widget-keys', { body, schema: widgetKeyViewSchema });

export const updateWidgetKey = (id: string, body: WidgetKeyUpdate): Promise<WidgetKeyView> =>
  request('PATCH', one(id), { body, schema: widgetKeyViewSchema });

export const regenerateWidgetKey = (id: string): Promise<WidgetKeyView> =>
  request('POST', `${one(id)}/regenerate`, { schema: widgetKeyViewSchema });

export const revokeWidgetKey = (id: string): Promise<void> => request('DELETE', one(id));
