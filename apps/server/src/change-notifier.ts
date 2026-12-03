import type { FastifyBaseLogger } from 'fastify';

/**
 * Realtime seam (5.1): called with the organization id after a committed write that changed
 * something. May be sync or async; it must never fail the request.
 */
export type ChangeNotifier = (organizationId: string) => void | Promise<void>;

/**
 * Wraps the optional notifier: a synchronous throw and a rejected promise are both logged and
 * swallowed (no unhandled rejection), and the request never waits for it.
 */
export function makeNotifier(
  notify: ChangeNotifier | undefined,
  log: FastifyBaseLogger,
  what: string,
): (organizationId: string) => void {
  return (organizationId) => {
    if (!notify) return;
    Promise.resolve()
      .then(() => notify(organizationId))
      .catch((err: unknown) => log.warn({ err }, `${what} notifyChanged failed`));
  };
}
