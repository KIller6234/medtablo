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
}

const CONFLICT_PRISMA_CODES = new Set(['P2034']);
const CONFLICT_PG_CODES = new Set(['40001', '40P01']);

function* chain(e: unknown): Generator<Shape> {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && cur && typeof cur === 'object'; depth++) {
    yield cur as Shape;
    cur = (cur as Shape).cause;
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
