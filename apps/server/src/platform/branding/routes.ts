// /api/platform/clients/:id/{branding,logo} (СА-17): the owner and the manager, with a reason.
import { LOGO_LIMITS } from '@medtablo/shared';
import { z } from 'zod';
import { BRANDING_SELECT, brandingFields } from '../../appearance/branding.js';
import { AppError, validate } from '../../http-errors.js';
import { INFO, infoOf, prepareLogo, storeLogo } from '../../logo/store.js';
import { MINUTE_MS } from '../../screens/limits.js';
import { WindowLimiter } from '../../screens/window-limiter.js';
import { reasonSchema, writePlatformAudit, type PlatformAuditEntry } from '../audit.js';
import { findClient } from '../clients/context.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';

/** A NUL byte or a control character must not reach the database. */
const params = z.object({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
});
const fieldsBody = z.object({ ...brandingFields, reason: reasonSchema }).strict();
/** The file travels as base64 inside JSON, so the reason stays out of the address and the logs. */
const logoBody = z.object({ data: z.base64().nullable(), reason: reasonSchema }).strict();
const LOGO_BODY_LIMIT = Math.ceil(LOGO_LIMITS.maxBytes / 3) * 4 + 4 * 1024;

export const brandingModule: PlatformModule = (scope, { db, clientIp, clock }) => {
  // Decoding an image is heavy: a platform user may upload at most this many logos per minute.
  const uploads = new WindowLimiter(10, MINUTE_MS, clock);
  const read = { onRequest: platformGuard('owner', 'manager') };
  const write = { onRequest: platformGuard('owner', 'manager') };

  scope.get('/clients/:id/branding', read, async (req) => {
    const { id } = validate(req).params(params);
    const { displayName, brandColor } = await findClient(db, id);
    const logo = await db.organizationLogo.findUnique({
      where: { organizationId: id },
      select: INFO,
    });
    return { displayName, brandColor, ...infoOf(logo) };
  });

  scope.patch('/clients/:id/branding', { ...write, bodyLimit: 16 * 1024 }, async (req) => {
    const { id } = validate(req).params(params);
    const { reason, ...next } = validate(req).body(fieldsBody);
    const saved = await db.$transaction(async (tx) => {
      await findClient(tx, id);
      const before = await tx.organization.findUniqueOrThrow({
        where: { id },
        select: BRANDING_SELECT,
      });
      if (before.displayName === next.displayName && before.brandColor === next.brandColor) {
        return false;
      }
      await tx.organization.update({ where: { id }, data: next });
      await writePlatformAudit(tx, {
        actor: req.platform!.user,
        ip: clientIp(req),
        action: 'branding.update',
        entity: 'branding',
        entityId: id,
        organizationId: id,
        before,
        after: next,
        reason,
      });
      return true;
    });
    // The write did not go through the tenant client, so the boards are told here.
    if (saved) scope.changes.touch(id);
    return next;
  });

  scope.put('/clients/:id/logo', { ...write, bodyLimit: LOGO_BODY_LIMIT }, async (req) => {
    const { id } = validate(req).params(params);
    const { data, reason } = validate(req).body(logoBody);
    const verdict = uploads.hit(req.platform!.user.id);
    if (!verdict.ok) {
      throw new AppError(429, 'rate_limited', 'Забагато запитів, спробуйте пізніше', {
        retryAfterSec: verdict.retryAfterSec,
      });
    }
    const prepared = data === null ? null : await prepareLogo(Buffer.from(data, 'base64'), req.log);
    const entry = (action: string): Omit<PlatformAuditEntry, 'before' | 'after'> => ({
      actor: req.platform!.user,
      ip: clientIp(req),
      action,
      entity: 'branding',
      entityId: id,
      organizationId: id,
      reason,
    });
    const described = (l: { mime: string; bytes: number; sha256: string }) => ({
      mime: l.mime,
      bytes: l.bytes,
      sha256: l.sha256.slice(0, 12),
    });
    const { row, changed } = await db.$transaction(async (tx) => {
      await findClient(tx, id);
      if (!prepared) {
        const prev = await tx.organizationLogo.findUnique({
          where: { organizationId: id },
          select: INFO,
        });
        if (!prev) return { row: null, changed: false };
        await tx.organizationLogo.delete({ where: { organizationId: id } });
        await writePlatformAudit(tx, {
          ...entry('branding.logo_delete'),
          before: described(prev),
        });
        return { row: null, changed: true };
      }
      const stored = await storeLogo(tx, id, prepared);
      if (stored.changed) {
        await writePlatformAudit(tx, {
          ...entry('branding.logo_update'),
          ...(stored.prev ? { before: described(stored.prev) } : {}),
          after: described(stored.row),
        });
      }
      return stored;
    });
    // The write did not go through the tenant client, so the boards are told here.
    if (changed) scope.changes.touch(id);
    return infoOf(row);
  });
};
