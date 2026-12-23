// Access to the product `sport` (ADR 0052): the common rules of the sector products, one check per call.
import { SPORT_PRODUCT } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import type { Entitlements } from '../platform/entitlements/index.js';
import { assertProductAccess, type SectorNeed } from '../sectors/access-check.js';

export type SportNeed = SectorNeed;
export const assertSportAccess = (
  entitlements: Entitlements,
  req: FastifyRequest,
  need: SectorNeed,
  branchId: string | null = null,
): Promise<void> => assertProductAccess(entitlements, req, SPORT_PRODUCT, need, branchId);
