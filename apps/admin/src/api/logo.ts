import { logoInfoSchema, type LogoInfo } from '@medtablo/shared';
import { request } from './client.js';

const URL = '/api/settings/organization/logo';

export const getLogo = (signal?: AbortSignal): Promise<LogoInfo> =>
  request('GET', URL, { schema: logoInfoSchema, ...(signal ? { signal } : {}) });

export const uploadLogo = (file: Blob): Promise<LogoInfo> =>
  request('PUT', URL, { file, schema: logoInfoSchema });

export const deleteLogo = (): Promise<LogoInfo> =>
  request('DELETE', URL, { schema: logoInfoSchema });
