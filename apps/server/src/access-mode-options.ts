// Options of an access (ДП-7, ADR 0021): a switched-off option turns its server API off. ONE hook,
// closed by default: every route under a prefix of OPTION_PREFIXES needs the option, so a new queue
// route is covered without an entry. Same hook for safe and unsafe methods (reading the settings of
// a switched-off module is refused too). An organization without any access record is not
// restricted (ADR 0017); a suspended access keeps its options (the cabinet is only read-only); a
// closed one has none.
//
// Branding (P2.14, ADR 0045) is enforced for the board background and footer routes only: the older
// own-brand routes (name, colour, logo) worked before options existed and stay open, so no existing
// clinic loses what it has. Pinned by a test. The public widget routes (/api/widget/,
// no session) check the option themselves (widget/service.ts), and so does the public API
// (/api/public/v1/, public-api/service.ts).
import type { FastifyInstance } from 'fastify';
import { AppError } from './http-errors.js';
import {
  CLIENT_PRODUCT,
  type EntitlementOption,
  type Entitlements,
} from './platform/entitlements/index.js';

export const OPTION_PREFIXES: Readonly<Record<string, EntitlementOption>> = {
  '/api/settings/queue': 'queue',
  '/api/widget-keys': 'widget',
  '/api/api-keys': 'api',
  '/api/organization/board-brand': 'branding',
};

/** Options without any server-side switch; keep in step with ADR 0021. None is left since ADR 0045. */
export const OPTIONS_NOT_ENFORCED: readonly EntitlementOption[] = [];

const TITLES: Record<EntitlementOption, string> = {
  queue: 'Черга',
  widget: 'Віджет',
  api: 'Публічний API',
  branding: 'Власний бренд',
};

export function optionOfRoute(route: string): EntitlementOption | null {
  for (const [prefix, option] of Object.entries(OPTION_PREFIXES)) {
    if (route === prefix || route.startsWith(`${prefix}/`)) return option;
  }
  return null;
}

export const optionDisabled = (option: EntitlementOption) =>
  new AppError(
    403,
    'option_disabled',
    `Опцію «${TITLES[option]}» вимкнено у вашому тарифі, зверніться до адміністратора платформи`,
  );

export async function optionEnabled(
  entitlements: Entitlements,
  organizationId: string,
  option: EntitlementOption,
): Promise<boolean> {
  const enabled = await entitlements.options(organizationId, CLIENT_PRODUCT);
  return enabled === null || enabled.includes(option);
}

export function registerOptionGuard(app: FastifyInstance, entitlements: Entitlements): void {
  app.addHook('preParsing', async (req, _reply, payload) => {
    if (!req.auth) return payload;
    const option = optionOfRoute(req.routeOptions.url ?? '');
    if (option && !(await optionEnabled(entitlements, req.auth.user.organizationId, option))) {
      throw optionDisabled(option);
    }
    return payload;
  });
}

/**
 * After a committed change of an access (platform routes, the daily job): the boards get a new state
 * version (alerts by status) and the queue poller re-reads the clinic (option). Never throws; the
 * poller would catch up within its 30 s refresh anyway.
 */
export async function accessChanged(app: FastifyInstance, organizationId: string): Promise<void> {
  app.changes.touch(organizationId);
  try {
    await app.queue.reload(organizationId);
  } catch (err) {
    app.log.warn({ err: (err as Error).name }, 'queue: reload after an access change failed');
  }
}
