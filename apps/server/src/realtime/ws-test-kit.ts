// Helpers of the WebSocket tests (not a test file): a real `ws` client against a listening app.
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import type { Kit } from '../screens/test-kit.js';

export async function listen(k: Kit): Promise<{ url: string; http: string }> {
  await k.app.listen({ port: 0, host: '127.0.0.1' });
  const { port } = k.app.server.address() as AddressInfo;
  return { url: `ws://127.0.0.1:${port}/ws/player`, http: `http://127.0.0.1:${port}` };
}

export interface Dial {
  ws: WebSocket;
  messages: Record<string, unknown>[];
  /** Resolves when the socket is open; or with the HTTP status when the upgrade was refused. */
  opened: Promise<{ status: number; headers?: IncomingHttpHeaders } | null>;
  /** Resolves with the close code (1006 when the connection dropped without a close frame). */
  closed: Promise<number>;
  closedAlready(): boolean;
  send(data: string | Buffer, binary?: boolean): void;
}

export function dial(
  url: string,
  o: { origin?: string; headers?: Record<string, string>; autoPong?: boolean } = {},
): Dial {
  const ws = new WebSocket(url, {
    ...(o.origin !== undefined ? { origin: o.origin } : {}),
    ...(o.headers ? { headers: o.headers } : {}),
    ...(o.autoPong === false ? { autoPong: false } : {}),
  });
  const messages: Record<string, unknown>[] = [];
  let done = false;
  ws.on('message', (d) => messages.push(JSON.parse(d.toString()) as Record<string, unknown>));
  const opened = new Promise<{ status: number; headers?: IncomingHttpHeaders } | null>(
    (resolve) => {
      ws.once('open', () => resolve(null));
      ws.once('unexpected-response', (_req, res) => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers });
        res.resume();
      });
      ws.once('error', () => resolve({ status: 0 }));
    },
  );
  const closed = new Promise<number>((resolve) => {
    ws.once('close', (code) => {
      done = true;
      resolve(code);
    });
  });
  return {
    ws,
    messages,
    opened,
    closed,
    closedAlready: () => done,
    send: (data, binary = false) => ws.send(data, { binary }),
  };
}

export const auth = (token: string) => JSON.stringify({ type: 'auth', token });

/** Dial, wait for open, send auth. */
export async function connectAuthed(
  url: string,
  token: string,
  o: Parameters<typeof dial>[1] = {},
): Promise<Dial> {
  const d = dial(url, o);
  const refused = await d.opened;
  if (refused) throw new Error(`upgrade refused: ${refused.status}`);
  d.send(auth(token));
  return d;
}

export async function waitFor(cond: () => boolean, ms = 3000, what = 'condition'): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Closes clients still open at the end of a test. */
export async function dropAll(list: Dial[]): Promise<void> {
  for (const d of list) if (!d.closedAlready()) d.ws.terminate();
  await Promise.all(list.map((d) => d.closed));
  list.length = 0;
}
