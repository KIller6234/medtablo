import { vi } from 'vitest';
import type { PublicUser } from '@medtablo/shared';

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export const errBody = (code: string, message: string) => ({ error: { code, message } });

export const makeUser = (role: PublicUser['role'], over: Partial<PublicUser> = {}): PublicUser => ({
  id: `id-${role}`,
  login: role,
  name: `Користувач ${role}`,
  role,
  ...over,
});

/** Route-based fetch mock: key is `METHOD /path`. Unknown routes fail the test loudly. */
export function mockApi(routes: Record<string, () => Response | Promise<Response>>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const handler = routes[key];
    if (!handler) throw new Error(`Unmocked request: ${key}`);
    return handler();
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
