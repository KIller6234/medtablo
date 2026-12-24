// Small helpers every sector product (sport, culture, later transport) used to copy: "not found" errors, the
// answer to a lost transaction race, and the date text of a `DATE` column. One place, so they cannot drift apart.
import { AppError } from '../http-errors.js';
import { isForeignKeyViolation, isTransactionConflict } from '../tx-errors.js';

export const gone = (what: string) => new AppError(404, 'not_found', `${what} не знайдено`);

/** A lost serializable race or a row that vanished under a foreign key: the same "try again" 409. */
export const stale = (e: unknown): never => {
  if (isTransactionConflict(e) || isForeignKeyViolation(e)) {
    throw new AppError(409, 'conflict', 'Дані змінилися, повторіть дію');
  }
  throw e;
};

export const dateOf = (s: string) => new Date(`${s}T00:00:00Z`);
export const dayText = (d: Date) => d.toISOString().slice(0, 10);
