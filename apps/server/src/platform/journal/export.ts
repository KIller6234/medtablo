// CSV export of the platform journal (СА-13): the same rows as the list, read by a cursor in small
// batches, so that a large journal never sits in memory.
import type { PrismaClient } from '../../db.js';
import { csvHeader, csvLine } from './csv.js';
import type { JournalFilters } from './schemas.js';
import { journalWhere, JOURNAL_SELECT, toJournalItems } from './service.js';

export const EXPORT_MAX_ROWS = 50_000;
const BATCH = 1000;

const COLUMNS = [
  'Коли (UTC)',
  'Хто',
  'Тип автора',
  'Від імені (підтримка)',
  'Дія',
  'Клієнт (id)',
  'Клієнт',
  'Причина',
  'Було',
  'Стало',
  'Деталі',
] as const;

const json = (value: unknown): string => (value == null ? '' : JSON.stringify(value));

/** What the export needs of a logger: counts and error classes, never values of the rows. */
export interface ExportLog {
  error(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface JournalExport {
  total: number;
  truncated: boolean;
  chunks: () => AsyncGenerator<string>;
}

/** Counts first (so that truncation can be told in a header); the rows are read lazily. */
export async function prepareExport(
  db: PrismaClient,
  filters: JournalFilters,
  limit = EXPORT_MAX_ROWS,
  log?: ExportLog,
): Promise<JournalExport> {
  const where = await journalWhere(db, filters);
  const total = await db.auditLog.count({ where });

  async function* chunks(): AsyncGenerator<string> {
    const expected = Math.min(total, limit);
    let cursor: string | undefined;
    let sent = 0;
    try {
      yield csvHeader(COLUMNS);
      while (sent < expected) {
        const rows = await db.auditLog.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: Math.min(BATCH, expected - sent),
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: JOURNAL_SELECT,
        });
        if (rows.length === 0) break;
        cursor = rows[rows.length - 1]!.id;
        sent += rows.length;
        const items = await toJournalItems(db, rows);
        yield items
          .map((r) =>
            csvLine([
              r.at.toISOString(),
              r.actor,
              r.actorType,
              r.impersonatedBy,
              r.action,
              r.client?.id,
              r.client?.name,
              r.reason,
              json(r.before),
              json(r.after),
              json(r.details),
            ]),
          )
          .join('');
      }
    } catch (err) {
      // The class and the code say what failed; a message may quote values.
      log?.error(
        { sent, expected, errorName: err instanceof Error ? err.name : typeof err },
        'journal export failed',
      );
      throw err;
    }
    // Rows are never deleted, so fewer rows than counted means the read ended early.
    if (sent !== expected) log?.warn({ sent, expected }, 'journal export row count differs');
  }
  return { total, truncated: total > limit, chunks };
}
