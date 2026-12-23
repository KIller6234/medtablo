// Access to a sector product (education ADR 0051, sport ADR 0052). Every route asks `entitlements.check` once; nothing else
// reads the status. No access, a closed or a suspended access (for a write) is refused with the same
// codes as the rest of the cabinet; a first access that starts later leaves the cabinet working, a returning client's one is view only (R1.3).
import type { FastifyRequest } from 'fastify';
import { AppError } from '../http-errors.js';
import type { Entitlements } from '../platform/entitlements/index.js';

export type SectorNeed = 'read' | 'write';

/** The same rules for every sector product (education, sport): one place answers "may this account do `need` here". */
export async function assertProductAccess(
  entitlements: Entitlements,
  req: FastifyRequest,
  productCode: string,
  need: SectorNeed,
  branchId: string | null = null,
): Promise<void> {
  const organizationId = req.auth!.user.organizationId;
  const r = await entitlements.check(organizationId, productCode, need, { branchId });
  if (r.ok) return;
  switch (r.reason) {
    case 'not_started':
      // As the read-only hook of access-mode.ts: a returning client's new access that has not started is
      // view only; the first access of a new client works before its start date (R1.3).
      if (need === 'write' && (await entitlements.returning(organizationId, productCode))) {
        throw new AppError(
          403,
          'access_not_started',
          'Доступ ще не розпочато: розділ доступний лише для перегляду до дати початку',
        );
      }
      return;
    case 'closed':
      throw new AppError(
        403,
        'access_closed',
        'Доступ до продукту завершено, зверніться до адміністратора платформи',
      );
    case 'suspended':
      throw new AppError(
        403,
        'access_suspended',
        'Доступ призупинено, зверніться до адміністратора платформи',
      );
    case 'branch_not_allowed':
      throw new AppError(403, 'branch_not_allowed', 'Ця філія не входить у ваш тариф');
    default:
      throw new AppError(403, 'product_not_available', 'Цей продукт недоступний для закладу');
  }
}
