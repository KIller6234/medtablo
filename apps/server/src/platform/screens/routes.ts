// /api/platform/screens (СА-5, read only): the owner and the manager (ADR 0017).
import { validate } from '../../http-errors.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { listQuery } from './schemas.js';
import { clientsWithScreens, listScreens } from './service.js';

export const screensModule: PlatformModule = (scope, { db, clock }) => {
  const read = { onRequest: platformGuard('owner', 'manager') };

  scope.get('/screens', read, async (req) =>
    listScreens(db, clock(), validate(req).query(listQuery)),
  );

  scope.get('/screens/clients', read, async () => ({ items: await clientsWithScreens(db) }));
};
