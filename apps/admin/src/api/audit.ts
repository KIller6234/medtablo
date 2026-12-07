import { auditPageSchema, type AuditPage } from '@medtablo/shared';
import { request } from './client.js';

export const AUDIT_PAGE = 50;

export const getAudit = (cursor?: string, signal?: AbortSignal): Promise<AuditPage> =>
  request(
    'GET',
    `/api/audit?limit=${AUDIT_PAGE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    { schema: auditPageSchema, ...(signal ? { signal } : {}) },
  );
