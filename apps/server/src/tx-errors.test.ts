import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerErrorHandling } from './http-errors.js';
import {
  isForeignKeyViolation,
  isPoolExhausted,
  isTransactionConflict,
  isUniqueViolation,
  withConflictRetry,
} from './tx-errors.js';

/** The real shape thrown by @prisma/adapter-pg on SQLSTATE 40001 (captured from a failing run). */
const adapterError = (originalCode: string) =>
  Object.assign(new Error('TransactionWriteConflict'), {
    name: 'DriverAdapterError',
    cause: { originalCode, originalMessage: 'x', kind: 'TransactionWriteConflict' },
  });

const conflicts: [string, unknown][] = [
  ['adapter 40001', adapterError('40001')],
  ['adapter 40P01 deadlock', adapterError('40P01')],
  ['Prisma P2034', Object.assign(new Error('x'), { code: 'P2034' })],
  [
    'Prisma P2028 closed transaction',
    Object.assign(
      new Error(
        'Transaction API error: Transaction already closed: A query cannot be executed on a committed transaction.',
      ),
      { code: 'P2028', meta: {} },
    ),
  ],
  ['raw pg 40001', Object.assign(new Error('x'), { code: '40001' })],
  ['raw pg 40P01', Object.assign(new Error('x'), { code: '40P01' })],
  ['wrapped in cause', new Error('outer', { cause: adapterError('40001') })],
  ['kind only', { kind: 'TransactionWriteConflict' }],
  [
    'raw query (P2010) with the driver error in meta',
    Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: { driverAdapterError: adapterError('40001') },
    }),
  ],
];

describe('transaction conflict classification', () => {
  it.each(conflicts)('%s is a conflict', (_n, e) => {
    expect(isTransactionConflict(e)).toBe(true);
  });

  it.each([
    ['plain error', new Error('boom')],
    ['unique violation', Object.assign(new Error('x'), { code: 'P2002' })],
    ['null', null],
    ['string', 'TransactionWriteConflict'],
    [
      'self-referencing cause loop',
      (() => {
        const e: { cause?: unknown } = new Error('loop');
        e.cause = e;
        return e;
      })(),
    ],
    [
      'FastifyError 4xx',
      Object.assign(new Error('bad'), { statusCode: 400, code: 'FST_ERR_CTP_INVALID_JSON_BODY' }),
    ],
    [
      'conflict deeper than 5 causes',
      (() => {
        let e: unknown = adapterError('40001');
        for (let i = 0; i < 5; i++) e = new Error('wrap', { cause: e });
        return e;
      })(),
    ],
  ])('%s is not a conflict', (_n, e) => {
    expect(isTransactionConflict(e)).toBe(false);
  });

  it.each([
    ['P2024 pool timeout', Object.assign(new Error('x'), { code: 'P2024' })],
    [
      'P2028 maxWait (real message)',
      Object.assign(
        new Error('Transaction API error: Unable to start a transaction in the given time.'),
        { code: 'P2028', meta: {} },
      ),
    ],
    [
      'P2028 timeout (real message)',
      Object.assign(
        new Error(
          'Transaction API error: A commit cannot be executed on an expired transaction. The timeout for this transaction was 300 ms, however 1512 ms passed since the start of the transaction.',
        ),
        { code: 'P2028', meta: { operation: 'commit', timeout: 300, timeTaken: 1512 } },
      ),
    ],
  ])('%s is overload, not a conflict', (_n, e) => {
    expect(isPoolExhausted(e)).toBe(true);
    expect(isTransactionConflict(e)).toBe(false);
  });

  it('a P2028 from a closed transaction is not overload', () => {
    const e = Object.assign(new Error('Transaction already closed'), { code: 'P2028' });
    expect(isPoolExhausted(e)).toBe(false);
  });
});

describe('global error handler', () => {
  const run = async (err: unknown) => {
    const app = Fastify();
    registerErrorHandling(app);
    app.get('/x', async () => {
      throw err;
    });
    const res = await app.inject({ url: '/x' });
    await app.close();
    return res;
  };

  it('maps a driver-adapter write conflict to 409 write_conflict', async () => {
    const res = await run(adapterError('40001'));
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('write_conflict');
  });

  it('maps pool exhaustion to 503 with Retry-After', async () => {
    const res = await run(Object.assign(new Error('pool secret'), { code: 'P2024' }));
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('2');
    expect(res.body).not.toContain('pool secret');
  });

  it.each([
    ['maxWait', 'Transaction API error: Unable to start a transaction in the given time.'],
    [
      'timeout',
      'Transaction API error: A commit cannot be executed on an expired transaction. The timeout for this transaction was 1 ms',
    ],
  ])('maps P2028 %s to 503 busy with Retry-After', async (_n, message) => {
    const res = await run(Object.assign(new Error(message), { code: 'P2028' }));
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('2');
    expect(res.json().error.code).toBe('busy');
  });

  it('maps a P2028 closed transaction to 409', async () => {
    const res = await run(
      Object.assign(new Error('Transaction already closed'), { code: 'P2028' }),
    );
    expect(res.statusCode).toBe(409);
  });

  it('keeps unknown errors as 500 without leaking details', async () => {
    const res = await run(new Error('secret detail'));
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret detail');
  });
});

describe('constraint violation classification', () => {
  const adapter = (originalCode: string, kind: string) =>
    Object.assign(new Error(kind), {
      name: 'DriverAdapterError',
      cause: { originalCode, kind },
    });
  it('recognises the driver-adapter and Prisma shapes', () => {
    expect(isUniqueViolation(adapter('23505', 'UniqueConstraintViolation'))).toBe(true);
    expect(isUniqueViolation(Object.assign(new Error('x'), { code: 'P2002' }))).toBe(true);
    expect(isUniqueViolation(new Error('x', { cause: adapter('23505', 'x') }))).toBe(true);
    expect(isForeignKeyViolation(adapter('23503', 'ForeignKeyConstraintViolation'))).toBe(true);
    expect(isForeignKeyViolation(Object.assign(new Error('x'), { code: 'P2003' }))).toBe(true);
  });
  it('does not mix them up or match noise', () => {
    expect(isUniqueViolation(adapter('23503', 'ForeignKeyConstraintViolation'))).toBe(false);
    expect(isForeignKeyViolation(adapter('23505', 'UniqueConstraintViolation'))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isForeignKeyViolation(new Error('boom'))).toBe(false);
    expect(isTransactionConflict(adapter('23505', 'UniqueConstraintViolation'))).toBe(false);
  });
});

describe('withConflictRetry', () => {
  const conflict = () => Object.assign(new Error('x'), { code: '40001' });
  const noSleep = { sleep: async () => {} };

  it('repeats the whole run on a conflict and passes the attempt number', async () => {
    const seen: number[] = [];
    const out = await withConflictRetry(async (n) => {
      seen.push(n);
      if (n < 3) throw conflict();
      return 'ok';
    }, noSleep);
    expect(out).toBe('ok');
    expect(seen).toEqual([1, 2, 3]);
  });

  it('gives up after the attempts and rethrows the conflict (a 409 for the client)', async () => {
    let calls = 0;
    const err = await withConflictRetry(async () => {
      calls++;
      throw conflict();
    }, noSleep).catch((e: unknown) => e);
    expect(calls).toBe(3);
    expect(isTransactionConflict(err)).toBe(true);
  });

  it('does not retry a closed transaction (P2028): the first attempt may have committed', async () => {
    let calls = 0;
    const closed = Object.assign(
      new Error(
        'Transaction already closed: A query cannot be executed on a committed transaction.',
      ),
      { code: 'P2028' },
    );
    const err = await withConflictRetry(async () => {
      calls++;
      throw closed;
    }, noSleep).catch((e: unknown) => e);
    expect(calls).toBe(1);
    expect(isTransactionConflict(err)).toBe(true); // still answered as 409
  });

  it('does not retry other errors and pauses between attempts', async () => {
    let calls = 0;
    await expect(
      withConflictRetry(async () => {
        calls++;
        throw new Error('boom');
      }, noSleep),
    ).rejects.toThrow('boom');
    expect(calls).toBe(1);
    const pauses: number[] = [];
    await withConflictRetry(
      async (n) => {
        if (n === 1) throw conflict();
      },
      { sleep: async (ms) => void pauses.push(ms) },
    );
    expect(pauses).toHaveLength(1);
    expect(pauses[0]).toBeGreaterThanOrEqual(10);
    expect(pauses[0]).toBeLessThan(50);
  });
});
