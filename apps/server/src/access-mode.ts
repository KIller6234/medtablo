// The read-only cabinet (ДП-4, ADR 0021). A suspended or closed access leaves the cabinet for
// viewing: every UNSAFE client request is refused by ONE hook, before its body is read, so a new
// route is closed by default and needs an entry in READ_ONLY_EXEMPT to stay open. Screens, the
// player and alerts never pass through here (alerts: only closed turns them off, on the way out in
// screens/alert-gate.ts, ДП-5; options: access-mode-options.ts, ДП-7), and an
// organization without any access record (`none`) behaves as before.
import type { FastifyInstance } from 'fastify';
import type { SupportContact } from '@medtablo/shared';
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
 * (Sign-in and the ticket exchange have no session, so the hook never sees them.) Revoking a key of
 * the website widget stays open too (ADR 0040) and of an API key (ADR 0043): it only takes access to the data away.
 */
export const READ_ONLY_EXEMPT: ReadonlySet<string> = new Set([
  'POST /api/auth/logout',
  'POST /api/auth/impersonation/end',
  'POST /api/account/password',
  'DELETE /api/widget-keys/:id',
  'DELETE /api/api-keys/:id',
  // A clinic whose access ended must still be able to ask the platform why (ADR 0047). The hourly
  // limits and the quota of files keep this from becoming a way around the closed cabinet.
  'POST /api/support/tickets',
  'POST /api/support/tickets/:id/messages',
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
  /** Start of a not-started access of a returning client (R1.3); null in every other case. */
  startsAt: string | null;
  /** Support contact of the platform (R1.2), only for a closed access; null otherwise or when not configured. */
  support: SupportContact | null;
  /** Present (true) only when the clinic has an open access to the product `education` (ADR 0051). */
  education?: true;
  /** The same for the product `sport` (ADR 0052). */
  sport?: true;
  /** The same for the product `culture` (ADR 0053). */
  culture?: true;
  /** The same for the product `transport` (ADR 0054). */
  transport?: true;
  /**
   * Present (false) only when the cabinet has to hide the clinic tabs (schedule, floors,
   * queue): the clinic has no open access to `medical` while another product is open. Absent
   * otherwise, also without any access record (`none`, behaves as before).
   */
  medical?: false;
}

type ReadOnlyReason = 'suspended' | 'closed' | 'not_started';

const REFUSALS: Record<ReadOnlyReason, { code: string; message: string }> = {
  closed: {
    code: 'access_closed',
    message:
      'Доступ закрито: кабінет доступний лише для перегляду, зверніться до адміністратора платформи',
  },
  suspended: {
    code: 'access_suspended',
    message:
      'Доступ призупинено: кабінет доступний лише для перегляду, зверніться до адміністратора платформи',
  },
  not_started: {
    code: 'access_not_started',
    message: 'Доступ ще не розпочато: кабінет доступний лише для перегляду до дати початку',
  },
};

const refusal = (reason: ReadOnlyReason) =>
  new AppError(403, REFUSALS[reason].code, REFUSALS[reason].message);

async function readOnlyReason(
  entitlements: Entitlements,
  organizationId: string,
): Promise<ReadOnlyReason | null> {
  const result = await entitlements.check(organizationId, CLIENT_PRODUCT, 'write');
  if (result.ok) return null;
  if (result.reason === 'suspended' || result.reason === 'closed') return result.reason;
  // A new access of a returning client that has not started: view-only like a suspended one.
  // A first access of a new client that starts later leaves the cabinet working.
  if (
    result.reason === 'not_started' &&
    (await entitlements.returning(organizationId, CLIENT_PRODUCT))
  ) {
    return 'not_started';
  }
  return null;
}

export function registerAccessMode(
  app: FastifyInstance,
  deps: {
    db: PrismaClient;
    clock?: () => number;
    schedule?: ScheduleOptions;
    support?: SupportContact;
  },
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
    const [state, reason, options, education, sport, culture, transport] = await Promise.all([
      entitlements.state(organizationId, CLIENT_PRODUCT),
      readOnlyReason(entitlements, organizationId),
      entitlements.options(organizationId, CLIENT_PRODUCT),
      entitlements.state(organizationId, 'education'),
      entitlements.state(organizationId, 'sport'),
      entitlements.state(organizationId, 'culture'),
      entitlements.state(organizationId, 'transport'),
    ]);
    const openProduct = (st: { status: string }) => st.status !== 'none' && st.status !== 'closed';
    const hasOther = [education, sport, culture, transport].some(openProduct);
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
      startsAt: reason === 'not_started' && state.startsAt ? state.startsAt.toISOString() : null,
      support: state.status === 'closed' ? (deps.support ?? null) : null,
      // The cabinet offers the tab of the product `education` only to a clinic that has an open access to it (ADR 0051).
      ...(education.status !== 'none' && education.status !== 'closed' ? { education: true } : {}),
      ...(sport.status !== 'none' && sport.status !== 'closed' ? { sport: true } : {}),
      ...(culture.status !== 'none' && culture.status !== 'closed' ? { culture: true } : {}),
      ...(transport.status !== 'none' && transport.status !== 'closed' ? { transport: true } : {}),
      // A clinic of another product only has no use for the doctors, floors and queue.
      ...(hasOther && !openProduct(state) ? { medical: false as const } : {}),
    };
  });
}
