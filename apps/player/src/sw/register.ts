/** How often a running board asks the server whether `sw.js` changed (the browser also checks on navigations). */
export const UPDATE_EVERY_MS = 3_600_000;

export interface RegisterEnv {
  /** `navigator.serviceWorker`, absent in old WebViews and in insecure contexts. */
  serviceWorker?: {
    register(
      url: string,
      opts: { scope: string; updateViaCache: 'none' },
    ): Promise<{ update(): Promise<unknown> }>;
  };
  /** `isSecureContext`: https or localhost; a worker cannot register anywhere else. */
  secure: boolean;
  listen(event: 'online' | 'visible', fn: () => void): () => void;
  setInterval(fn: () => void, ms: number): () => void;
}

/**
 * Registers `/sw.js` (scope `/`). Everything about it is optional: no support, an insecure origin,
 * private mode or a failing registration leave the board exactly as it is without a worker.
 * Returns a function that stops the update checks.
 */
export async function registerServiceWorker(env: RegisterEnv): Promise<() => void> {
  const none = () => undefined;
  if (!env.secure || !env.serviceWorker) return none;
  try {
    const reg = await env.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
    const check = () => void Promise.resolve(reg.update()).catch(none);
    const offs = [
      env.setInterval(check, UPDATE_EVERY_MS),
      env.listen('online', check),
      env.listen('visible', check),
    ];
    return () => offs.forEach((off) => off());
  } catch {
    return none;
  }
}

export function browserRegisterEnv(): RegisterEnv {
  const sw = typeof navigator === 'undefined' ? undefined : navigator.serviceWorker;
  return {
    ...(sw ? { serviceWorker: sw } : {}),
    secure: typeof isSecureContext !== 'undefined' && isSecureContext,
    listen(event, fn) {
      const [target, name] =
        event === 'visible'
          ? ([document, 'visibilitychange'] as const)
          : ([window, 'online'] as const);
      const handler = () => {
        if (event === 'online' || document.visibilityState === 'visible') fn();
      };
      target.addEventListener(name, handler);
      return () => target.removeEventListener(name, handler);
    },
    setInterval(fn, ms) {
      const id = setInterval(fn, ms);
      return () => clearInterval(id);
    },
  };
}
