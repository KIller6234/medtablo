// An admin session over the API for the E2E specs that need data fast (the real admin UI is used
// where the spec is about the UI). Logins go through `loginGate` (10/min/IP limit, shared log).
import { expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { loginGate } from './login-gate.js';
import { ADMIN_LOGIN, ADMIN_PASSWORD } from './stack.js';

export interface AdminApi {
  ctx: APIRequestContext;
  floorId(number: number): Promise<string>;
  clearDoctors(): Promise<void>;
  createDoctor(d: {
    floorId: string;
    name: string;
    cabinet: string;
    spec?: string;
  }): Promise<string>;
  setCabinet(id: string, cabinet: string): Promise<void>;
  pair(code: string, name: string, floorId: string | null): Promise<string>;
  deleteScreen(id: string): Promise<void>;
  dispose(): Promise<void>;
}

/** `baseURL`: the API (or the admin dev server that proxies it); `origin`: a value its CSRF check allows. */
export async function adminApi(baseURL: string, origin: string): Promise<AdminApi> {
  const ctx = await request.newContext({ baseURL, extraHTTPHeaders: { origin } });
  await loginGate();
  const login = await ctx.post('/api/auth/login', {
    data: { login: ADMIN_LOGIN, password: ADMIN_PASSWORD },
  });
  expect(login.status(), 'admin API login').toBe(200);
  const ok = async (res: Awaited<ReturnType<APIRequestContext['get']>>, want: number[]) => {
    expect(want, `${res.url()} -> ${res.status()} ${await res.text()}`).toContain(res.status());
    return res;
  };
  return {
    ctx,
    async floorId(number) {
      const body = (await (await ok(await ctx.get('/api/floors'), [200])).json()) as {
        items: { id: string; number: number }[];
      };
      const f = body.items.find((x) => x.number === number);
      expect(f, `floor ${number}`).toBeTruthy();
      return f!.id;
    },
    async clearDoctors() {
      const body = (await (await ok(await ctx.get('/api/doctors'), [200])).json()) as {
        items: { id: string }[];
      };
      for (const d of body.items) await ok(await ctx.delete(`/api/doctors/${d.id}`), [204]);
    },
    async createDoctor({ floorId, name, cabinet, spec = 'Терапевт' }) {
      const res = await ok(
        await ctx.post('/api/doctors', {
          data: { floorId, spec, name, cabinet, hours: ['00:00–23:59', '', '', '', ''] },
        }),
        [201],
      );
      return ((await res.json()) as { id: string }).id;
    },
    async setCabinet(id, cabinet) {
      await ok(await ctx.patch(`/api/doctors/${id}`, { data: { cabinet } }), [200]);
    },
    async pair(code, name, floorId) {
      const res = await ok(
        await ctx.post('/api/screens/pair', { data: { code, name, floorId } }),
        [201],
      );
      return ((await res.json()) as { id: string }).id;
    },
    async deleteScreen(id) {
      await ok(await ctx.delete(`/api/screens/${id}`), [204]);
    },
    dispose: () => ctx.dispose(),
  };
}

/** The 6-digit code on the pairing screen of an unpaired board. */
export async function pairingCode(board: Page): Promise<string> {
  const label = await board.locator('.pair-code').getAttribute('aria-label');
  const code = (label ?? '').replace(/\s/g, '');
  expect(code).toMatch(/^\d{6}$/);
  return code;
}
