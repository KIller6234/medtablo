// A local stand-in for api.alerts.in.ua (v2 IoT), for tests and manual runs. NEVER the real API:
// the service is pointed at it with ALERTS_API_BASE / the `baseUrl` option. The answer shapes are
// the ones documented at https://devs.alerts.in.ua/ (a JSON string of R/Y/P/N characters; errors
// are JSON objects; `Last-Modified` / `If-Modified-Since` / 304 as the docs describe).
import Fastify, { type FastifyInstance } from 'fastify';

export type FakeMode =
  | 'ok'
  | 'unauthorized' // 401
  | 'forbidden' // 403
  | 'too_many' // 429 (+ Retry-After when `retryAfter` is set)
  | 'server_error' // 500
  | 'not_found' // 404 (an unknown uid)
  | 'hang' // never answers (client timeout)
  | 'garbage' // 200 with a body that is not JSON
  | 'wrong_shape' // 200, valid JSON, not a 27-character R/Y/P/N string
  | 'huge' // 200 with a body over the size limit
  | 'drop'; // closes the connection without an answer

export interface FakeUpstreamState {
  mode: FakeMode;
  /** Answer of the by-oblast endpoint. */
  oblasts: string;
  /** Answer of `active_air_raid_alerts/{uid}.json` per uid (404-like `N` when missing). */
  regions: Record<string, string>;
  /** Mode applied only to the region endpoint (default: `mode`). */
  regionMode?: FakeMode;
  retryAfter?: number;
  /** Sent as `Last-Modified`; a matching `If-Modified-Since` gets a 304. null = no header. */
  lastModified: string | null;
  /** Token the fake accepts. Anything else is a 401. */
  token: string;
}

export interface FakeRequest {
  path: string;
  authorization: string | undefined;
  ifModifiedSince: string | undefined;
  hadQuery: boolean;
  at: number;
}

export const QUIET = 'N'.repeat(27);
/** Index 21 (Харківська) red, 3 (Дніпропетровська) partial, 13 yellow. */
export const SAMPLE = (() => {
  const a = QUIET.split('');
  a[21] = 'R';
  a[3] = 'P';
  a[13] = 'Y';
  return a.join('');
})();

export interface FakeUpstream {
  url: string;
  state: FakeUpstreamState;
  requests: FakeRequest[];
  close(): Promise<void>;
}

export async function startFakeUpstream(
  init: Partial<FakeUpstreamState> & { token?: string } = {},
): Promise<FakeUpstream> {
  const state: FakeUpstreamState = {
    mode: 'ok',
    oblasts: QUIET,
    regions: {},
    lastModified: null,
    token: 'test-token-not-real-0123456789',
    ...init,
  };
  const requests: FakeRequest[] = [];
  const app: FastifyInstance = Fastify({ logger: false });
  const answer = async (
    mode: FakeMode,
    req: { headers: Record<string, string | string[] | undefined>; raw: { destroy(): void } },
    reply: import('fastify').FastifyReply,
    body: string,
  ) => {
    if (req.headers.authorization !== `Bearer ${state.token}`) {
      return reply.status(401).send({ message: 'API error. Please contact support for details.' });
    }
    switch (mode) {
      case 'unauthorized':
        return reply.status(401).send({ message: 'API error. Please contact support.' });
      case 'forbidden':
        return reply.status(403).send({ message: 'API error. Please contact support.' });
      case 'too_many':
        if (state.retryAfter !== undefined) reply.header('retry-after', String(state.retryAfter));
        return reply.status(429).send({ message: 'Too many requests' });
      case 'not_found':
        return reply.status(404).send({ message: 'not found' });
      case 'server_error':
        return reply.status(500).send({ message: 'boom' });
      case 'hang':
        return new Promise(() => undefined); // the test client times out
      case 'garbage':
        return reply.status(200).type('application/json').send('<html>not json{{');
      case 'wrong_shape':
        return reply.status(200).type('application/json').send(JSON.stringify('RRR'));
      case 'huge':
        return reply
          .status(200)
          .type('application/json')
          .send(JSON.stringify('R'.repeat(2 * 1024 * 1024)));
      case 'drop':
        req.raw.destroy();
        return reply;
      case 'ok': {
        const ims = req.headers['if-modified-since'];
        if (state.lastModified) {
          reply.header('last-modified', state.lastModified);
          if (ims === state.lastModified) return reply.status(304).send();
        }
        return reply.status(200).type('application/json').send(JSON.stringify(body));
      }
    }
  };
  const record = (req: { url: string; headers: Record<string, string | string[] | undefined> }) => {
    requests.push({
      path: req.url.split('?')[0]!,
      authorization: req.headers.authorization as string | undefined,
      ifModifiedSince: req.headers['if-modified-since'] as string | undefined,
      hadQuery: req.url.includes('?'),
      at: Date.now(),
    });
  };
  app.get('/v2/iot/active_air_raid_alerts_by_oblast.json', async (req, reply) => {
    record(req);
    return answer(state.mode, req, reply, state.oblasts);
  });
  app.get<{ Params: { uidFile: string } }>(
    '/v2/iot/active_air_raid_alerts/:uidFile',
    async (req, reply) => {
      record(req);
      const uid = req.params.uidFile.replace(/\.json$/, '');
      return answer(state.regionMode ?? state.mode, req, reply, state.regions[uid] ?? 'N');
    },
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    requests,
    close: async () => {
      app.server.closeAllConnections(); // `hang` requests never finish
      await app.close();
    },
  };
}
