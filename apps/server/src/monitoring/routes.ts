// GET /api/platform/monitoring (СА-7): the same snapshot the notification rules use. Counts, states
// and timestamps only: no error text, no token, no client names.
import { platformGuard } from '../platform/guard.js';
import type { PlatformModule } from '../platform/modules.js';

export const monitoringModule: PlatformModule = (scope) => {
  scope.get('/monitoring', { onRequest: platformGuard('owner', 'manager') }, async () =>
    scope.monitoring.snapshot(),
  );
};
