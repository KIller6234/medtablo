// The read-only cabinet (ДП-4, ADR 0021). A suspended or closed access leaves the cabinet for
// viewing: every UNSAFE client request is refused by ONE hook, before its body is read, so a new
// route is closed by default and needs an entry in READ_ONLY_EXEMPT to stay open. Screens, the
// player and alerts never pass through here (alerts: only closed turns them off, on the way out in
// screens/alert-gate.ts, ДП-5; options: access-mode-options.ts, ДП-7), and an
// organization without any access record (`none`) behaves as before.
import type { FastifyInstance } from 'fastify';
import { guard } from './auth/index.js';
import { isUnsafeMethod } from './auth/impersonation-policy.js';
import type { PrismaClient } from './db.js';
import { registerOptionGuard } from './access-mode-options.js';
import { AppError } from './http-errors.js';
import {
  CLIENT_PRODUCT,
  ENTITLEMENT_OPTIONS,
  createEntitlements,
  type Entitlements,
} from './platform/entitlements/index.js';
import {
  DEFAULT_SCHEDULE,
  suspensionAt,
  type ScheduleOptions,
} from './platform/status/transitions.js';

/**
 * Unsafe client routes that stay open in a read-only cabinet: sign-out, ending a support session and
 * the own password. An explicit list, not a prefix: a new `/api/auth/*` route is closed until named.
 * (Sign-in and the ticket exchange have no session, so the hook never sees them.)
 */
export const READ_ONLY_EXEMPT: ReadonlySet<string> = new Set([
  'POST /api/auth/logout',
  'POST /api/auth/impersonation/end',
  'POST /api/account/password',
]);

export const isReadOnlyExempt = (method: string, route: string): boolean =>
  READ_ONLY_EXEMPT.has(`${method} ${route}`);

export interface AccessView {
  status: 'none' | 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
  endsAt: string | null;
  readOnly: boolean;
  /** When a lapsing access (trial, active, past_due) becomes suspended; otherwise null. */
  suspendsAt: string | null;
  /** Names of the switched-on options (ДП-7); every option while there is no access record. */
  options: string[];
}

const refusal = (reason: 'suspended' | 'closed') =>
  reason === 'closed'
    ? new AppError(
        403,
        'access_closed',
        'Доступ закрито: кабінет доступний лише для перегляду, зверніться до адміністратора платформи',
      )
    : new AppError(
        403,
        'access_suspended',
        'Доступ призупинено: кабінет доступний лише для перегляду, зверніться до адміністратора платформи',
      );

async function readOnlyReason(
  entitlements: Entitlements,
  organizationId: string,
): Promise<'suspended' | 'closed' | null> {
  const result = await entitlements.check(organizationId, CLIENT_PRODUCT, 'write');
  return !result.ok && (result.reason === 'suspended' || result.reason === 'closed')
    ? result.reason
    : null;
}

export function registerAccessMode(
  app: FastifyInstance,
  deps: { db: PrismaClient; clock?: () => number; schedule?: ScheduleOptions },
): void {
  const entitlements = createEntitlements({
    db: deps.db,
    ...(deps.clock ? { clock: deps.clock } : {}),
  });
  const schedule = deps.schedule ?? DEFAULT_SCHEDULE;

  // `preParsing` runs after the route's own `guard()` (so `req.auth` is set) and before the body is
  // parsed. Requests without a client session (sign-in, screens, platform) are not its business.
  app.addHook('preParsing', async (req, _reply, payload) => {
    if (!req.auth || !isUnsafeMethod(req.method)) return payload;
    if (isReadOnlyExempt(req.method, req.routeOptions.url ?? '')) return payload;
    const reason = await readOnlyReason(entitlements, req.auth.user.organizationId);
    if (reason) throw refusal(reason);
    return payload;
  });

  // After the read-only hook: a suspended or closed cabinet is told that first.
  registerOptionGuard(app, entitlements);

  app.get('/api/access', { onRequest: guard() }, async (req): Promise<AccessView> => {
    const organizationId = req.auth!.user.organizationId;
    const [state, reason, options] = await Promise.all([
      entitlements.state(organizationId, CLIENT_PRODUCT),
      readOnlyReason(entitlements, organizationId),
      entitlements.options(organizationId, CLIENT_PRODUCT),
    ]);
    const lapsing = ['trial', 'active', 'past_due'].includes(state.status);
    return {
      status: state.status,
      endsAt: state.endsAt?.toISOString() ?? null,
      readOnly: reason !== null,
      suspendsAt:
        lapsing && state.endsAt
          ? suspensionAt(state.endsAt, schedule.graceDays).toISOString()
          : null,
      options: [...(options ?? ENTITLEMENT_OPTIONS)],
    };
  });
}
