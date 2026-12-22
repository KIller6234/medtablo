// The cabinet side of the letters about offline screens (КК-5, ADR 0046): administrator and owner
// only, reading included (editors and viewers neither see nor change who gets mail). The journal gets
// the switch, the threshold and the NUMBER of recipients, never an address.
import {
  OFFLINE_NOTIFY_LIMITS,
  offlineNotifyInputSchema,
  type OfflineNotifyView,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { withConflictRetry } from '../tx-errors.js';

export function registerOfflineNotifyRoutes(
  app: FastifyInstance,
  deps: { db: PrismaClient; mailConfigured: boolean | (() => boolean) },
): void {
  const { db } = deps;
  const admin = { onRequest: guard('admin') };
  const CANDIDATE = { id: true, login: true, name: true, role: true } as const;
  const verified = { email: { not: null }, emailVerifiedAt: { not: null } } as const;

  app.get('/api/offline-notify', admin, async (req, reply): Promise<OfflineNotifyView> => {
    const scoped = tenantDb(req, db);
    const [row, candidates] = await Promise.all([
      scoped.offlineNotifySettings.findFirst(),
      scoped.user.findMany({
        where: verified,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: CANDIDATE,
      }),
    ]);
    const ids = new Set(candidates.map((c) => c.id));
    reply.header('cache-control', 'no-store');
    return {
      settings: {
        enabled: row?.enabled ?? false,
        thresholdMin: row?.thresholdMin ?? OFFLINE_NOTIFY_LIMITS.thresholdMin.default,
        recipientIds: (row?.recipientIds ?? []).filter((id) => ids.has(id)),
      },
      candidates,
      mailConfigured:
        typeof deps.mailConfigured === 'function' ? deps.mailConfigured() : deps.mailConfigured,
    };
  });

  app.put('/api/offline-notify', admin, async (req) => {
    const body = validate(req).body(offlineNotifyInputSchema);
    const recipientIds = [...new Set(body.recipientIds)];
    const scoped = tenantDb(req, db);
    const userId = req.auth!.user.id;
    if (recipientIds.length > 0) {
      const found = await scoped.user.count({ where: { id: { in: recipientIds }, ...verified } });
      if (found !== recipientIds.length) {
        throw new AppError(
          400,
          'invalid_recipients',
          'Одержувачем може бути лише користувач закладу з підтвердженою поштою',
        );
      }
    }
    await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const data = {
            enabled: body.enabled,
            thresholdMin: body.thresholdMin,
            recipientIds,
            updatedBy: userId,
          };
          const old = await tx.offlineNotifySettings.findFirst({
            select: { organizationId: true },
          });
          if (old) await tx.offlineNotifySettings.updateMany({ data });
          // organizationId is added by the tenant client.
          else await tx.offlineNotifySettings.create({ data: data as never });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    req.audit = {
      entity: 'offline-notify',
      action: 'offlinenotify.update',
      entityId: req.auth!.user.organizationId,
      details: {
        enabled: body.enabled,
        thresholdMin: body.thresholdMin,
        recipients: recipientIds.length,
      },
    };
    return { ...body, recipientIds };
  });
}
