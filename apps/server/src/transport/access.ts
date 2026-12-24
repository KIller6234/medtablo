// Access to the product `transport` (ADR 0054): the common rules of the sector products, one check per call.
import { TRANSPORT_PRODUCT } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import type { Entitlements } from '../platform/entitlements/index.js';
import { assertProductAccess, type SectorNeed } from '../sectors/access-check.js';

export const assertTransportAccess = (
  entitlements: Entitlements,
  req: FastifyRequest,
  need: SectorNeed,
  branchId: string | null = null,
): Promise<void> => assertProductAccess(entitlements, req, TRANSPORT_PRODUCT, need, branchId);
