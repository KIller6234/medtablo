// Dev-only stand-in for a clinic's queue system (task 7.3): GET /api/dev/queue-mock. It is
// registered ONLY with QUEUE_ALLOW_LOCAL=true outside production (queue/index.ts), requires the Bearer key (so
// the header authentication of the poller is really exercised) and returns a list of calls that
// changes over time. Query parameters:
//   format   root (default: a bare array) | nested ({ data: { calls: [...] } }) | alt (other field names)
//   tick     fixed time step instead of the clock (a test makes the list change on demand)
//   scenario ok (default) | 429 | 500 | garbage | huge | redirect | hang | gzip
// Never reachable in production, never touches the database.
import type { FastifyInstance } from 'fastify';
import { timingSafeEqual } from 'node:crypto';

export const DEFAULT_MOCK_KEY = 'dev-queue-key';
const STEP_MS = 10_000;

function sameKey(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Three calls that move on every step: tickets A(n), A(n+1), A(n+2) to cabinets 1..3 (and "Каб. 2"). */
export function mockCalls(step: number): { ticket: string; cabinet: string }[] {
  const cabinets = ['1', '2', '3', 'Каб. 4'];
  return [0, 1, 2].map((i) => ({
    ticket: `A${100 + ((step + i) % 900)}`,
    cabinet: cabinets[(step + i) % cabinets.length]!,
  }));
}

export function registerQueueDevMock(app: FastifyInstance, key: string | undefined): void {
  const expected = key || DEFAULT_MOCK_KEY;
  app.get('/api/dev/queue-mock', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('Bearer ') || !sameKey(auth.slice(7), expected)) {
      return reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'unauthorized' });
    }
    const step = /^\d{1,9}$/.test(q.tick ?? '') ? Number(q.tick) : Math.floor(Date.now() / STEP_MS);
    switch (q.scenario) {
      case '429':
        return reply.code(429).header('retry-after', '7').send({ error: 'slow down' });
      case '500':
        return reply.code(500).send({ error: 'boom' });
      case 'garbage':
        return reply.type('application/json').send('{"oops": ');
      case 'huge':
        return reply
          .type('application/json')
          .send(JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024) }));
      case 'redirect':
        return reply.redirect('http://169.254.169.254/latest/meta-data/', 302);
      case 'hang':
        await new Promise((r) => setTimeout(r, 30_000).unref());
        return reply.send([]);
      case 'gzip':
        return reply
          .header('content-encoding', 'gzip')
          .type('application/json')
          .send(Buffer.from([0x1f, 0x8b]));
    }
    const calls = mockCalls(step);
    if (q.format === 'nested') return { data: { calls } };
    if (q.format === 'alt') {
      return {
        items: calls.map((c, i) => ({ number: Number(c.ticket.slice(1)), room: c.cabinet, n: i })),
      };
    }
    return calls;
  });
}
