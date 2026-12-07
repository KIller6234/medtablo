import {
  alertRegionListSchema,
  alertSettingsViewSchema,
  alertTestViewSchema,
  alertStatusViewSchema,
  type AlertRegionOption,
  type AlertSettingsView,
  type AlertTestBody,
  type AlertTestView,
  type AlertStatusView,
} from '@medtablo/shared';
import { request } from './client.js';

export const getAlertSettings = (signal?: AbortSignal): Promise<AlertSettingsView> =>
  request('GET', '/api/settings/alerts', {
    schema: alertSettingsViewSchema,
    ...(signal ? { signal } : {}),
  });

export const saveAlertSettings = (body: AlertSettingsView): Promise<AlertSettingsView> =>
  request('PUT', '/api/settings/alerts', { body, schema: alertSettingsViewSchema });

export const getAlertStatus = (signal?: AbortSignal): Promise<AlertStatusView> =>
  request('GET', '/api/settings/alerts/status', {
    schema: alertStatusViewSchema,
    ...(signal ? { signal } : {}),
  });

export const postAlertTest = (body: AlertTestBody): Promise<AlertTestView> =>
  request('POST', '/api/settings/alerts/test', { body, schema: alertTestViewSchema });

/** Districts and communities of one oblast slot (static list on the server, no provider request). */
export const getAlertRegions = (
  oblast: number,
  signal?: AbortSignal,
): Promise<AlertRegionOption[]> =>
  request('GET', `/api/alerts/regions?oblast=${oblast}`, {
    schema: alertRegionListSchema,
    ...(signal ? { signal } : {}),
  });
