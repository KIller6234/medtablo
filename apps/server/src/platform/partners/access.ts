// The guard of the partner routes (ADR 0050): platformGuard('partner') lets only a partner login in
// (no existing route names it), partnerScope re-reads the partner and takes its id from the SESSION.
// Nothing downstream reads a partner id from a body, a query or an address.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ipBucketKey } from '../../client-ip.js';
import type { PrismaClient } from '../../db.js';
import { AppError } from '../../http-errors.js';
import { platformGuard } from '../guard.js';

const suspended = () =>
  new AppError(403, 'partner_suspended', 'Обліковий запис партнера призупинено');

export const partnerScope = (db: PrismaClient) =>
  async function partnerScopeHook(req: FastifyRequest): Promise<void> {
    const user = req.platform?.user;
    if (!user || user.role !== 'partner' || !user.partnerId) {
      throw new AppError(403, 'forbidden', 'Недостатньо прав');
    }
    const partner = await db.partner.findUnique({
      where: { id: user.partnerId },
      select: { status: true },
    });
    if (partner?.status !== 'active') throw suspended();
  };

/** The partner of this request: the session's, nothing else. Only after the guards. */
export function partnerIdOf(req: FastifyRequest): string {
  const id = req.platform?.user.role === 'partner' ? req.platform.user.partnerId : null;
  if (!id) throw new AppError(403, 'forbidden', 'Недостатньо прав');
  return id;
}

export interface PartnerLimits {
  /** Reads per partner login and minute. */
  read: { max: number; timeWindowMs: number };
  /** Changes per partner login and minute. */
  write: { max: number; timeWindowMs: number };
}
export const PARTNER_LIMITS: PartnerLimits = {
  read: { max: 120, timeWindowMs: 60_000 },
  write: { max: 20, timeWindowMs: 60_000 },
};

/**
 * The onRequest chain of a partner route: the guard, the scope, a limit per login (after the guard,
 * so it is the login that is counted, and before the body is read).
 */
export function partnerHooks(
  scope: FastifyInstance,
  db: PrismaClient,
  limits: PartnerLimits,
  kind: 'read' | 'write',
  clientIp: (req: FastifyRequest) => string,
) {
  const w = limits[kind];
  const check = scope.createRateLimit({
    max: w.max,
    timeWindow: w.timeWindowMs,
    keyGenerator: (req: FastifyRequest) =>
      `partner:${kind}:${req.platform?.user.id ?? ipBucketKey(clientIp(req))}`,
  });
  const limit = async (req: FastifyRequest) => {
    const result = await check(req);
    if (!result.isAllowed && result.isExceeded) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };
  return [platformGuard('partner'), partnerScope(db), limit];
}
