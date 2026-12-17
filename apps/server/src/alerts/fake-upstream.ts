// A local stand-in for api.ukrainealarm.com (API v3), for tests and manual runs. NEVER the real
// API: the service is pointed at it with UKRAINEALARM_API_BASE / the `baseUrl` option. The answer
// shapes are the ones in `docs/ALERTS.md` / ADR 0015 (a flat array of regions with `activeAlerts`).
// It checks `Authorization` equals the test key EXACTLY (no "Bearer") and counts requests, so tests
// can assert the request governor.
import { gzipSync } from 'node:zlib';
import Fastify, { type FastifyInstance } from 'fastify';

export type FakeMode =
  | 'ok'
  | 'unauthorized' // 401
  | 'forbidden' // 403
  | 'too_many' // 429, text/plain like Cloudflare (+ Retry-After when `retryAfter` is set)
  | 'server_error' // 500
  | 'cloudflare_html' // 520 with an HTML page
  | 'hang' // never answers (client deadline)
  | 'stall_body' // 200 headers, then the body never ends
  | 'trickle' // 200 headers, then one byte every 50 ms forever
  | 'garbage' // 200 with a body that is not JSON
  | 'wrong_shape' // 200, valid JSON, not an array
  | 'bad_entry' // 200, an array whose entry has no activeAlerts
  | 'huge' // 200 with a body over the size limit
  | 'bomb' // 200 gzip (Content-Encoding) that expands far over the limit
  | 'redirect' // 302 to /redirected
  | 'drop'; // closes the connection without an answer

export interface FakeUpstreamState {
  mode: FakeMode;
  /** The `/api/v3/alerts` answer: the provider's flat array of regions with active alerts. */
  alerts: unknown[];
  /** The optional `/api/v3/regions` answer. */
  regions?: unknown;
  retryAfter?: number;
  /** The key the fake accepts, compared as is. Anything else (also "Bearer <key>") is a 401. */
  token: string;
}

export interface FakeRequest {
  path: string;
  authorization: string | undefined;
  hadQuery: boolean;
  at: number;
}

export const FAKE_TOKEN = 'test-key-not-real-0123456789abcdef';

type Level = 'Red' | 'Yellow';
const NOW = '2026-12-06T10:00:00Z';

/** One entry of the provider's list about `regionId` with its own alert (the shape of the sample). */
export function alertEntry(
  regionId: string,
  level: Level,
  opts: {
    regionType?: 'State' | 'District' | 'Community';
    type?: string;
    /** Extra alerts inherited from the parent district, as the provider copies them. */
    inherited?: { regionId: string; level: Level }[];
    /**
     * The provider's start time of the alert (ISO). Default: the fixed `NOW`. `null`: the provider
     * gives no time at all (no `createdAt`, no `lastUpdate`), as an old or odd answer may.
     */
    createdAt?: string | null;
  } = {},
): unknown {
  const regionType = opts.regionType ?? 'State';
  const time = opts.createdAt === undefined ? NOW : opts.createdAt;
  const mk = (id: string, rt: string, type: string, lv: Level) => ({
    regionId: id,
    regionType: rt,
    type,
    ...(time === null ? {} : { lastUpdate: time }),
    activeAlertLevels: [
      { alertLevel: lv, reason: '', ...(time === null ? {} : { createdAt: time }) },
    ],
  });
  return {
    regionId,
    regionType,
    regionName: `region ${regionId}`,
    regionEngName: '',
    lastUpdate: NOW,
    activeAlerts: [
      mk(regionId, regionType, opts.type ?? 'AIR', level),
      ...(opts.inherited ?? []).map((i) => mk(i.regionId, 'District', 'AIR', i.level)),
    ],
  };
}

/** No alerts anywhere. */
export const QUIET: unknown[] = [];
/**
 * Kharkiv oblast (slot 21, id 22) red, ONE Dnipropetrovsk district (slot 3, oblast id 9) red so the
 * oblast is partial, Lviv oblast (slot 13, id 27) yellow.
 */
export const SAMPLE: unknown[] = [
  alertEntry('22', 'Red'),
  alertEntry('47', 'Red', { regionType: 'District' }),
  alertEntry('27', 'Yellow'),
];

export interface FakeUpstream {
  url: string;
  state: FakeUpstreamState;
  requests: FakeRequest[];
  close(): Promise<void>;
}

export async function startFakeUpstream(
  init: Partial<FakeUpstreamState> = {},
): Promise<FakeUpstream> {
  const state: FakeUpstreamState = {
    mode: 'ok',
    alerts: QUIET,
    token: FAKE_TOKEN,
    ...init,
  };
  const requests: FakeRequest[] = [];
  const app: FastifyInstance = Fastify({ logger: false });
  const record = (req: { url: string; headers: Record<string, string | string[] | undefined> }) => {
    requests.push({
      path: req.url.split('?')[0]!,
      authorization: req.headers.authorization as string | undefined,
      hadQuery: req.url.includes('?'),
      at: Date.now(),
    });
  };
  const answer = async (
    req: {
      headers: Record<string, string | string[] | undefined>;
      raw: { destroy(): void };
    },
    reply: import('fastify').FastifyReply,
    body: unknown,
  ) => {
    // The key AS IS: "Bearer <key>" is refused, exactly as the real API treats it.
    if (req.headers.authorization !== state.token) {
      return reply.status(401).type('application/json').send({ message: 'Unauthorized' });
    }
    switch (state.mode) {
      case 'unauthorized':
        return reply.status(401).send({ message: 'Unauthorized' });
      case 'forbidden':
        return reply.status(403).send({ message: 'Forbidden' });
      case 'too_many':
        if (state.retryAfter !== undefined) reply.header('retry-after', String(state.retryAfter));
        return reply
          .status(429)
          .type('text/plain')
          .send('The number of requests in 1 minute has been exceeded. Please wait 60 seconds');
      case 'server_error':
        return reply.status(500).send({ message: 'boom' });
      case 'cloudflare_html':
        return reply
          .status(520)
          .type('text/html')
          .send('<html><body>Web server error</body></html>');
      case 'hang':
        return new Promise(() => undefined); // the client deadline ends it
      case 'stall_body':
      case 'trickle': {
        reply.hijack();
        const raw = reply.raw;
        raw.writeHead(200, { 'content-type': 'application/json' });
        raw.write('[');
        if (state.mode === 'trickle') {
          const t = setInterval(() => raw.write(' '), 50);
          raw.on('close', () => clearInterval(t));
        }
        return reply;
      }
      case 'garbage':
        return reply.status(200).type('application/json').send('<html>not json{{');
      case 'wrong_shape':
        return reply
          .status(200)
          .type('application/json')
          .send(JSON.stringify({ alerts: [] }));
      case 'bad_entry':
        return reply
          .status(200)
          .type('application/json')
          .send(JSON.stringify([{ regionId: '1' }]));
      case 'huge':
        return reply
          .status(200)
          .type('application/json')
          .send(JSON.stringify(['x'.repeat(3 * 1024 * 1024)]));
      case 'bomb':
        return reply
          .status(200)
          .type('application/json')
          .header('content-encoding', 'gzip')
          .send(gzipSync(Buffer.from(`["${' '.repeat(6 * 1024 * 1024)}"]`)));
      case 'redirect':
        return reply.status(302).header('location', '/redirected').send();
      case 'drop':
        req.raw.destroy();
        return reply;
      case 'ok':
        return reply.status(200).type('application/json').send(JSON.stringify(body));
    }
  };
  app.get('/api/v3/alerts', async (req, reply) => {
    record(req);
    return answer(req, reply, state.alerts);
  });
  app.get('/api/v3/regions', async (req, reply) => {
    record(req);
    return answer(req, reply, state.regions ?? { states: [] });
  });
  app.get('/redirected', async (req, reply) => {
    record(req);
    return reply.status(200).send('[]');
  });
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
