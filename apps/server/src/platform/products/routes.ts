// /api/platform/products (ДП-1): both roles read, only the owner changes (ADR 0017).
import { validate } from '../../http-errors.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { productBody, productParams } from './schemas.js';
import { listProducts, updateProduct } from './service.js';

const BODY_LIMIT = 16 * 1024;

export const productsModule: PlatformModule = (scope, { db, clientIp }) => {
  scope.get('/products', { onRequest: platformGuard('owner', 'manager') }, async (req) => ({
    canEdit: req.platform!.user.role === 'owner',
    items: await listProducts(db),
  }));

  scope.patch(
    '/products/:code',
    { onRequest: platformGuard('owner'), bodyLimit: BODY_LIMIT },
    async (req) => {
      const { code } = validate(req).params(productParams);
      const body = validate(req).body(productBody);
      const change = { actor: req.platform!.user, ip: clientIp(req), reason: body.reason };
      await updateProduct(db, change, code, body);
      return { ok: true };
    },
  );
};
