import {
  organizationProfileSchema,
  type OrganizationProfile,
  type OrganizationProfileUpdate,
} from '@medtablo/shared';
import { request } from './client.js';

export const getOrganization = (signal?: AbortSignal): Promise<OrganizationProfile> =>
  request('GET', '/api/organization', {
    schema: organizationProfileSchema,
    ...(signal ? { signal } : {}),
  });

export const saveOrganization = (body: OrganizationProfileUpdate): Promise<OrganizationProfile> =>
  request('PUT', '/api/organization', { body, schema: organizationProfileSchema });
