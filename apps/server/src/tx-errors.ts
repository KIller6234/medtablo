/**
 * Classification of database errors raised by concurrent writes. With the pg driver adapter
 * (Prisma 7) a Postgres serialization failure or deadlock does NOT surface as a Prisma error with
 * code P2034: it is a `DriverAdapterError` (message "TransactionWriteConflict", no `code`) whose
 * `cause` carries `{ kind, originalCode: '40001' | '40P01' }`. Classify by every known shape.
 */
interface Shape {
  code?: unknown;
  name?: unknown;
  message?: unknown;
  kind?: unknown;
  originalCode?: unknown;
  cause?: unknown;
  /** A raw query (P2010) keeps the driver error here instead of in `cause`. */
  meta?: { driverAdapterError?: unknown };
}

const CONFLICT_PRISMA_CODES = new Set(['P2034']);
const CONFLICT_PG_CODES = new Set(['40001', '40P01']);

function* chain(e: unknown): Generator<Shape> {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && cur && typeof cur === 'object'; depth++) {
    yield cur as Shape;
    cur = (cur as Shape).cause ?? (cur as Shape).meta?.driverAdapterError;
  }
}

const isCode = (v: unknown, set: Set<string>) => typeof v === 'string' && set.has(v);

/**
 * Prisma P2028 ("Transaction API error") covers three cases, told apart by message (verified
 * against Prisma 7 + adapter-pg):
 *  - "Unable to start a transaction in the given time." -> `maxWait` exceeded (pool overload)
 *  - "... on an expired transaction. The timeout for this transaction was N ms ..." -> `timeout`
 *  - "Transaction already closed: ... committed/rolled back transaction" -> a conflict aftermath
 * The first two are overload (503), only the last is a conflict (409).
 */
const OVERLOAD_MESSAGE =
  /Unable to start a transaction|expired transaction|timeout for this transaction/i;
const isOverloadMessage = (m: unknown): boolean =>
  typeof m === 'string' && OVERLOAD_MESSAGE.test(m);

/** Serialization failure, deadlock, write conflict, or a closed/timed-out transaction handle. */
export function isTransactionConflict(e: unknown): boolean {
  for (const s of chain(e)) {
    if (isCode(s.code, CONFLICT_PRISMA_CODES) || isCode(s.code, CONFLICT_PG_CODES)) return true;
    // P2028 is ambiguous; only "closed by a finished/rolled-back transaction" is a conflict.
    if (s.code === 'P2028' && !isOverloadMessage(s.message)) return true;
    if (isCode(s.originalCode, CONFLICT_PG_CODES)) return true;
    if (s.kind === 'TransactionWriteConflict') return true;
  }
  return false;
}

/**
 * Overload, retryable later: P2024 (no free pooled connection), or P2028 caused by `maxWait`
 * (could not start a transaction) or `timeout` (transaction took too long).
 */
export function isPoolExhausted(e: unknown): boolean {
  for (const s of chain(e)) {
    if (s.code === 'P2024') return true;
    if (s.code === 'P2028' && isOverloadMessage(s.message)) return true;
  }
  return false;
}

const UNIQUE_PRISMA_CODES = new Set(['P2002']);
const UNIQUE_PG_CODES = new Set(['23505']);
const FK_PRISMA_CODES = new Set(['P2003']);
const FK_PG_CODES = new Set(['23503']);

/**
 * Constraint violations. With the pg driver adapter (Prisma 7) they are NOT P2002/P2003: the
 * error is a `DriverAdapterError` whose `cause` has `{ kind, originalCode: '23505' | '23503' }`.
 * Both shapes are recognised, so route code never inspects `code` itself.
 */
function matches(e: unknown, prisma: Set<string>, pg: Set<string>, kind: string): boolean {
  for (const s of chain(e)) {
    if (isCode(s.code, prisma) || isCode(s.code, pg)) return true;
    if (isCode(s.originalCode, pg)) return true;
    if (s.kind === kind) return true;
  }
  return false;
}

/** A unique index/constraint was violated (SQLSTATE 23505). */
export const isUniqueViolation = (e: unknown): boolean =>
  matches(e, UNIQUE_PRISMA_CODES, UNIQUE_PG_CODES, 'UniqueConstraintViolation');

/** A foreign key was violated (SQLSTATE 23503): referenced row missing, or still referenced. */
export const isForeignKeyViolation = (e: unknown): boolean =>
  matches(e, FK_PRISMA_CODES, FK_PG_CODES, 'ForeignKeyConstraintViolation');

const isClosedTransaction = (e: unknown): boolean => {
  for (const s of chain(e)) if (s.code === 'P2028' && !isOverloadMessage(s.message)) return true;
  return false;
};

export interface RetryOptions {
  attempts?: number;
  /** Pause before the next attempt (injectable for tests). Default: 10-50 ms of jitter. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Repeats a whole read-check-write transaction when Postgres aborts it with a serialization failure
 * or deadlock (SERIALIZABLE may abort a correct transaction, also because of unrelated rows: the
 * predicate locks of small tables are coarse). A small jittered pause spreads the retries; the last
 * conflict is rethrown (the error handler answers 409 `write_conflict`). Other errors are not retried.
 */
export async function withConflictRetry<T>(
  run: (attempt: number) => Promise<T>,
  { attempts = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run(attempt);
    } catch (err) {
      // P2028 "transaction already closed" is NOT retried: the first attempt may have committed, a
      // repeat would then report changed=false or a 404. It still ends as 409 via the error handler.
      if (attempt >= attempts || !isTransactionConflict(err) || isClosedTransaction(err)) throw err;
      await sleep(10 + Math.random() * 40);
    }
  }
}
