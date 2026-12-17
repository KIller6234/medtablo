// /api/platform/screens (СА-5). Reading: the owner and the manager (ADR 0017). Unpair: the owner
// only, with a reason; it takes a TV off a clinic's wall.
//
// "Reload the player" is NOT here: no per-screen command channel to the player exists (the player
// reloads itself at night, R1.8b; a socket close only reconnects). It waits for P3.8.
import type { FastifyRequest } from 'fastify';
import { ipBucketKey } from '../../client-ip.js';
import { AppError, validate } from '../../http-errors.js';
import { platformGuard, requireStepUp } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { listQuery, screenParams, unpairBody } from './schemas.js';
import { clientsWithScreens, listScreens, unpairScreen } from './service.js';

const BODY_LIMIT = 4 * 1024;
const WRITE_DEFAULT = { max: 10, timeWindowMs: 60_000 };

export const screensModule: PlatformModule = (scope, { db, clock, clientIp, bulkRateLimit }) => {
  const read = { onRequest: platformGuard('owner', 'manager') };
  const window = bulkRateLimit ?? WRITE_DEFAULT;

  // `canUnpair` lets the page hide the button for the manager; the route checks the role itself.
  scope.get('/screens', read, async (req) => ({
    canUnpair: req.platform!.user.role === 'owner',
    ...(await listScreens(db, clock(), validate(req).query(listQuery), (id) =>
      scope.screenControl.deviceOf(id),
    )),
  }));

  scope.get('/screens/clients', read, async () => ({ items: await clientsWithScreens(db) }));

  // Same pattern as the bulk change: per IP before the guard (401 and 403 are counted too) and per
  // user after it, on top of the global limit of the platform.
  const spec = { max: window.max, timeWindow: window.timeWindowMs };
  const perIp = scope.createRateLimit(spec);
  const perUser = scope.createRateLimit({
    ...spec,
    keyGenerator: (req) => req.platform?.user.id ?? ipBucketKey(clientIp(req)),
  });
  const limit = (check: typeof perIp) => async (req: FastifyRequest) => {
    const result = await check(req);
    if (!result.isAllowed && result.isExceeded) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };

  scope.post(
    '/screens/:id/unpair',
    {
      onRequest: [limit(perIp), platformGuard('owner'), limit(perUser), requireStepUp],
      bodyLimit: BODY_LIMIT,
    },
    async (req) => {
      const { id } = validate(req).params(screenParams);
      const { reason } = validate(req).body(unpairBody);
      const out = await unpairScreen(
        db,
        { actor: req.platform!.user, ip: clientIp(req), reason },
        id,
      );
      // After the commit the database already refuses the token; this drops what the process
      // remembers. A failure must not turn a done change into an error, and a repeat call closes
      // a socket that was left open (closing is idempotent).
      try {
        scope.screenControl.revoked(id, out.oldHash);
        if (out.changed) scope.changes.touch(out.organizationId);
      } catch (err) {
        req.log.error(
          { err: (err as Error).name, screenId: id },
          'screen revoke: in-memory step failed',
        );
      }
      return { id, status: 'unpaired' as const, changed: out.changed };
    },
  );
};
