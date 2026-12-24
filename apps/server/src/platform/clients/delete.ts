// Deleting a client is soft only (Organization.deletedAt): the rows and the address stay, and only a
// developer can bring it back. Everything that lets the client in or keeps it on a wall is revoked
// in the same transaction.
import { endSupportSessionsWhere } from '../../auth/impersonation.js';
import type { PrismaClient } from '../../db.js';
import { AppError } from '../../http-errors.js';
import { writePlatformAudit } from '../audit.js';
import { conflict, findClient, notFound, sameName, type Change } from './context.js';

export interface DeletedScreen {
  id: string;
  /** Null for a screen that was not paired; the caller forgets the others in memory. */
  oldHash: string | null;
}

export async function deleteClient(
  db: PrismaClient,
  clock: () => number,
  change: Change,
  organizationId: string,
  confirmName: string,
): Promise<DeletedScreen[]> {
  const now = new Date(clock());
  return db.$transaction(async (tx) => {
    const client = await findClient(tx, organizationId);
    if (!sameName(confirmName, client.name)) {
      throw new AppError(400, 'confirm_name_mismatch', 'Назва клієнта введена неточно');
    }
    // The row lock comes first: it waits for (and holds off) whatever is being added to the client,
    // an access among them. Then of parallel calls one wins, the other finds nothing.
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId} FOR UPDATE`;
    const { count } = await tx.organization.updateMany({
      where: { id: organizationId, deletedAt: null },
      data: { deletedAt: now },
    });
    if (count !== 1) throw notFound();
    // Only `closed` may switch the boards, and their air-raid warnings, off (ADR 0021).
    const open = await tx.entitlement.count({
      where: { organizationId, status: { not: 'closed' } },
    });
    if (open > 0) throw conflict('access_open', 'Спершу закрийте доступ клієнта');

    const where = { organizationId };
    await endSupportSessionsWhere(tx, where, change.ip);
    await tx.session.deleteMany({ where });
    await tx.impersonationTicket.deleteMany({ where });
    await tx.passwordResetToken.deleteMany({ where });
    await tx.invitation.updateMany({
      where: { ...where, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    // The website widget of the client stops answering (ADR 0040).
    await tx.widgetKey.updateMany({
      where: { ...where, revokedAt: null },
      data: { revokedAt: now },
    });
    // The API keys of the client stop answering (ADR 0043).
    await tx.apiKey.updateMany({
      where: { ...where, revokedAt: null },
      data: { revokedAt: now },
    });
    // Own mail texts of the client are removed with it (ADR 0044).
    await tx.mailTemplate.deleteMany({ where });
    // The letters about offline screens stop with the client (ADR 0046).
    await tx.screenOfflineNotice.deleteMany({ where });
    await tx.offlineNotifySettings.deleteMany({ where });
    // Requests of the client to support, with their messages and files, and the internal notes of the
    // team about them (ADR 0047). The notes have no foreign key: they are removed by name.
    await tx.supportNote.deleteMany({ where });
    await tx.supportAttachment.deleteMany({ where });
    await tx.supportMessage.deleteMany({ where });
    await tx.supportTicket.deleteMany({ where });
    // Own fields of the client (ADR 0049): the client is soft-deleted, so the CASCADE does not fire.
    await tx.customField.deleteMany({ where });
    // The timetable of the product `education` (ADR 0051): the screens let go of their group first (Restrict).
    await tx.screen.updateMany({
      where: { ...where, eduGroupId: { not: null } },
      data: { eduGroupId: null },
    });
    // The sport tables (ADR 0052): the same order, screens first (Restrict), then what points at a venue.
    await tx.screen.updateMany({
      where: { ...where, sportVenueId: { not: null } },
      data: { sportVenueId: null },
    });
    await tx.sportChange.deleteMany({ where });
    await tx.sportSession.deleteMany({ where });
    await tx.sportSection.deleteMany({ where });
    await tx.sportVenue.deleteMany({ where });
    await tx.sportHoliday.deleteMany({ where });
    await tx.sportSettings.deleteMany({ where });
    // The culture tables (ADR 0053): screens first (Restrict), then shows, then what they point at.
    await tx.screen.updateMany({
      where: { ...where, cultureVenueId: { not: null } },
      data: { cultureVenueId: null },
    });
    await tx.cultureShow.deleteMany({ where });
    await tx.cultureEvent.deleteMany({ where });
    await tx.cultureVenue.deleteMany({ where });
    await tx.cultureHoliday.deleteMany({ where });
    await tx.cultureSettings.deleteMany({ where });
    // The transport tables (ADR 0054): screens first (Restrict), then changes and departures, then what they point at.
    await tx.screen.updateMany({
      where: { ...where, transportStopId: { not: null } },
      data: { transportStopId: null },
    });
    await tx.transportChange.deleteMany({ where });
    await tx.transportDeparture.deleteMany({ where });
    await tx.transportRoute.deleteMany({ where });
    await tx.transportStop.deleteMany({ where });
    await tx.transportHoliday.deleteMany({ where });
    await tx.transportSettings.deleteMany({ where });
    await tx.eduLesson.deleteMany({ where });
    await tx.eduSubstitution.deleteMany({ where });
    await tx.eduHoliday.deleteMany({ where });
    await tx.eduBell.deleteMany({ where });
    await tx.eduGroup.deleteMany({ where });
    await tx.eduSettings.deleteMany({ where });
    // The board background picture is removed with the client (ADR 0045); its address answers 404 at once.
    await tx.organizationBackground.deleteMany({ where });
    const users = await tx.user.updateMany({
      where,
      data: { emailVerifyTokenHash: null, emailVerifyExpiresAt: null },
    });
    // The hash is read by the same statement that clears it (rows are locked first).
    const screens = await tx.$queryRaw<DeletedScreen[]>`
      UPDATE "Screen" AS s SET "tokenHash" = NULL
      FROM (SELECT id, "tokenHash" FROM "Screen"
            WHERE "organizationId" = ${organizationId} FOR UPDATE) AS o
      WHERE s.id = o.id
      RETURNING s.id, o."tokenHash" AS "oldHash"`;
    await writePlatformAudit(tx, {
      ...change,
      action: 'client.delete',
      entity: 'organization',
      entityId: organizationId,
      organizationId,
      before: {
        name: client.name,
        users: users.count,
        screens: screens.filter((s) => s.oldHash !== null).length,
      },
      after: { deleted: true },
    });
    return screens;
  });
}
