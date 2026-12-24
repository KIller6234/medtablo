// Access to the product `culture` (ADR 0053): the common rules of the sector products, one check per call.
import { CULTURE_PRODUCT } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import type { Entitlements } from '../platform/entitlements/index.js';
import { assertProductAccess, type SectorNeed } from '../sectors/access-check.js';

export const assertCultureAccess = (
  entitlements: Entitlements,
  req: FastifyRequest,
  need: SectorNeed,
  branchId: string | null = null,
): Promise<void> => assertProductAccess(entitlements, req, CULTURE_PRODUCT, need, branchId);
