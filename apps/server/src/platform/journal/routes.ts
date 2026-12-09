// /api/platform/journal (СА-13): the platform owner only (ADR 0017). Reading only: the rows are
// immutable and there is no route that could change them.
import { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import { AppError, validate } from '../../http-errors.js';
import { writePlatformAudit } from '../audit.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { prepareExport } from './export.js';
import { createExportGate, releaseOnClose } from './gate.js';
import { exportQuery, journalQuery } from './schemas.js';
import { journalOptions, listJournal } from './service.js';

/** Per platform user: two at a time, five a minute. The general per-IP limit applies on top. */
const EXPORT_GATE = { maxConcurrent: 2, perMinute: 5 };

/**
 * The export is a GET that writes a journal row, so a page of another site must not be able to
 * trigger it: the browser says where the request comes from (`Sec-Fetch-Site`), and our own client
 * also sends `X-Requested-With: fetch`, which a cross-site page cannot add without a CORS grant.
 */
async function fromOwnClient(req: FastifyRequest): Promise<void> {
  const site = req.headers['sec-fetch-site'];
  if (site === 'same-origin' || site === 'none' || req.headers['x-requested-with'] === 'fetch') {
    return;
  }
  throw new AppError(403, 'forbidden', 'Недостатньо прав');
}

export const journalModule: PlatformModule = (scope, { db, clientIp, clock }) => {
  const gate = createExportGate(EXPORT_GATE);
  const owner = { onRequest: platformGuard('owner') };

  scope.get('/journal', owner, async (req) => listJournal(db, validate(req).query(journalQuery)));

  scope.get('/journal/options', owner, async () => journalOptions(db));

  // Reading too, but a bulk copy of the journal is itself a journal entry (filters, never rows).
  scope.get(
    '/journal/export.csv',
    {
      onRequest: [platformGuard('owner'), fromOwnClient],
      // A HEAD would run the handler too, and write the journal row.
      exposeHeadRoute: false,
    },
    async (req, reply) => {
      const filters = validate(req).query(exportQuery);
      const user = req.platform!.user;
      const slot = gate.acquire(user.id, clock());
      if (!slot.ok) {
        reply.header('Retry-After', String(slot.retryAfterSec));
        throw new AppError(429, 'too_many_requests', 'Забагато експортів, спробуйте пізніше');
      }
      try {
        const file = await prepareExport(db, filters, undefined, req.log);
        await db.$transaction((tx) =>
          writePlatformAudit(tx, {
            actor: user,
            ip: clientIp(req),
            action: 'journal.export',
            entity: 'journal',
            after: { filters, total: file.total, truncated: file.truncated },
            reason: 'Експорт журналу в CSV',
          }),
        );
        const day = new Date(clock()).toISOString().slice(0, 10);
        const stream = releaseOnClose(Readable.from(file.chunks()), slot.release);
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', `attachment; filename="journal-${day}.csv"`)
          .header('Cache-Control', 'no-store')
          .header('X-Content-Type-Options', 'nosniff')
          .header('X-Export-Truncated', String(file.truncated))
          .send(stream);
      } catch (err) {
        slot.release();
        throw err;
      }
    },
  );
};
