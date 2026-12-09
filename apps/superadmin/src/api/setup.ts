import { z } from 'zod';
import { request } from './client.js';

const inspectSchema = z.object({ email: z.string() });
const startSchema = z.object({ secret: z.string(), uri: z.string(), state: z.string() });

export type SetupStart = z.infer<typeof startSchema>;

const PATH = '/api/platform/auth/setup';

/** The token goes in a header: a URL ends up in access logs, a header does not. */
export async function inspectSetupLink(token: string, signal?: AbortSignal): Promise<string> {
  const res = await request('GET', PATH, {
    schema: inspectSchema,
    headers: { 'X-Setup-Token': token },
    ...(signal ? { signal } : {}),
  });
  return res.email;
}

export const startSetup = (token: string, password: string): Promise<SetupStart> =>
  request('POST', `${PATH}/start`, { body: { token, password }, schema: startSchema });

export async function completeSetup(token: string, state: string, code: string): Promise<void> {
  await request('POST', `${PATH}/complete`, { body: { token, state, code } });
}
