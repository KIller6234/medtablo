import {
  alertSettingsViewSchema,
  alertTestViewSchema,
  alertStatusViewSchema,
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
