// Access to the product `education` (ADR 0051): the rules are the common ones of the sector products.
import { EDU_PRODUCT } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import type { Entitlements } from '../platform/entitlements/index.js';
import { assertProductAccess, type SectorNeed } from '../sectors/access-check.js';

export type EduNeed = SectorNeed;
export { assertProductAccess };

export const assertEduAccess = (
  entitlements: Entitlements,
  req: FastifyRequest,
  need: SectorNeed,
  branchId: string | null = null,
): Promise<void> => assertProductAccess(entitlements, req, EDU_PRODUCT, need, branchId);
