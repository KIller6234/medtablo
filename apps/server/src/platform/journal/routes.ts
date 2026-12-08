// /api/platform/journal (СА-13): the platform owner only (ADR 0017). Reading only: the rows are
// immutable and there is no route that could change them.
import { validate } from '../../http-errors.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { journalQuery } from './schemas.js';
import { journalOptions, listJournal } from './service.js';

export const journalModule: PlatformModule = (scope, { db }) => {
  const owner = { onRequest: platformGuard('owner') };

  scope.get('/journal', owner, async (req) => listJournal(db, validate(req).query(journalQuery)));

  scope.get('/journal/options', owner, async () => journalOptions(db));
};
