// Cross-tenant isolation for EVERY client-owned model: client A cannot list, get, count, change or
// remove a row of client B. A model added to TENANT_MODELS without a row here fails the first test.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../tests/support/purge-platform-audit.js';
import { createPrisma } from './db.js';
import { forOrganization, NOOP_HOOKS, TENANT_MODELS } from './tenant.js';

const db = createPrisma();
const orgs = { a: '', b: '' };

/** The calls every model shares; the generated delegates have no common type. */
interface Delegate {
  findMany(args?: object): Promise<Record<string, unknown>[]>;
  findFirst(args: object): Promise<Record<string, unknown> | null>;
  findUnique(args: object): Promise<Record<string, unknown> | null>;
  count(args?: object): Promise<number>;
  update(args: object): Promise<unknown>;
  updateMany(args: object): Promise<{ count: number }>;
  delete(args: object): Promise<unknown>;
  deleteMany(args?: object): Promise<{ count: number }>;
}
const delegate = (client: object, model: string) =>
  (client as Record<string, Delegate>)[model.charAt(0).toLowerCase() + model.slice(1)]!;

/** Per model: the unique key of B's row and a change that would be visible. */
const rows: Record<string, { key: Record<string, string>; change: object }> = {};

beforeAll(async () => {
  orgs.a = (await db.organization.create({ data: { name: 'isolation A' } })).id;
  orgs.b = (await db.organization.create({ data: { name: 'isolation B' } })).id;
  const organizationId = orgs.b;
  const floor = await db.floor.create({ data: { organizationId, number: 1 } });
  const doctor = await db.doctor.create({
    data: { organizationId, floorId: floor.id, spec: 's', name: 'n', hours: ['', '', '', '', ''] },
  });
  const language = await db.language.create({ data: { organizationId, code: 'de', name: 'de' } });
  const screen = await db.screen.create({ data: { organizationId, name: 'screen' } });
  const group = await db.screenGroup.create({ data: { organizationId, name: 'group' } });
  const branch = await db.branch.create({ data: { organizationId, name: 'branch' } });
  const user = await db.user.create({
    data: { organizationId, login: 'isolation-user-b', passwordHash: 'x' },
  });
  const session = await db.session.create({
    data: { organizationId, userId: user.id, tokenHash: 'isolation-b', expiresAt: new Date() },
  });
  const journal = await db.auditLog.create({
    data: { organizationId, actor: 'b', action: 'x' },
  });
  const settings = await db.settings.create({
    data: { organizationId, langRotation: {}, alerts: {}, queue: {} },
  });
  await db.organizationLogo.create({
    data: {
      organizationId,
      mime: 'image/png',
      data: new Uint8Array([1]),
      width: 1,
      height: 1,
      bytes: 1,
      sha256: 'a'.repeat(64),
      token: 'b'.repeat(32),
    },
  });
  await db.organizationBackground.create({
    data: {
      organizationId,
      mime: 'image/webp',
      data: new Uint8Array([1]),
      width: 1,
      height: 1,
      bytes: 1,
      sha256: 'a'.repeat(64),
      token: createHash('sha256').update(`bg-${organizationId}`).digest('hex').slice(0, 32),
    },
  });
  const entitlement = await db.entitlement.create({
    data: {
      organizationId,
      productCode: 'medical',
      limits: { screens: 1, branches: 1, users: 1 },
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: new Date('2027-01-01T00:00:00Z'),
      status: 'active',
      createdBy: 'test',
    },
  });
  const invitation = await db.invitation.create({
    data: {
      organizationId,
      email: 'isolation@example.org',
      role: 'viewer',
      tokenHash: 'a'.repeat(64),
      expiresAt: new Date('2030-01-01T00:00:00Z'),
      invitedByUserId: user.id,
    },
  });
  const reset = await db.passwordResetToken.create({
    data: {
      organizationId,
      userId: user.id,
      tokenHash: 'b'.repeat(64),
      expiresAt: new Date('2030-01-01T00:00:00Z'),
    },
  });
  const widgetKey = await db.widgetKey.create({
    data: {
      organizationId,
      publicKey: `wk_${'i'.repeat(22)}`,
      consentAt: new Date('2026-01-01T00:00:00Z'),
      consentBy: user.id,
    },
  });
  const apiKey = await db.apiKey.create({
    data: {
      organizationId,
      prefix: 'mtk_abcd',
      keyHash: createHash('sha256').update(`iso-${organizationId}`).digest('hex'),
      createdBy: user.id,
    },
  });
  const mailTemplate = await db.mailTemplate.create({
    data: {
      organizationId,
      kind: 'invitation',
      lang: 'uk',
      subject: 'Тема',
      body: 'Текст {{link}}',
      updatedBy: user.id,
    },
  });
  const offlineSettings = await db.offlineNotifySettings.create({
    data: { organizationId, enabled: true, updatedBy: user.id },
  });
  const offlineNotice = await db.screenOfflineNotice.create({
    data: { organizationId, screenId: screen.id, episodeSeenAt: new Date() },
  });
  const ticket = await db.supportTicket.create({
    data: { organizationId, subject: 'Тема', createdBy: user.id, createdByName: 'U' },
  });
  const supportMessage = await db.supportMessage.create({
    data: {
      organizationId,
      ticketId: ticket.id,
      author: 'client',
      authorId: user.id,
      authorName: 'U',
      body: 'x',
    },
  });
  const supportFile = await db.supportAttachment.create({
    data: {
      organizationId,
      ticketId: ticket.id,
      messageId: supportMessage.id,
      name: 'a.png',
      mime: 'image/png',
      bytes: 3,
      sha256: 'x',
      data: Buffer.from([1, 2, 3]),
    },
  });
  const customField = await db.customField.create({
    data: {
      organizationId,
      productCode: 'education',
      key: 'x_note',
      definition: { key: 'x_note', type: 'text', label: { uk: 'Н', en: 'N' } },
    },
  });
  const eduGroup = await db.eduGroup.create({ data: { organizationId, name: '5-А' } });
  const eduBell = await db.eduBell.create({
    data: { organizationId, number: 1, startTime: '08:30', endTime: '09:15' },
  });
  const eduLesson = await db.eduLesson.create({
    data: { organizationId, groupId: eduGroup.id, weekday: 1, lessonNumber: 1, subject: 'М' },
  });
  const eduSubstitution = await db.eduSubstitution.create({
    data: {
      organizationId,
      groupId: eduGroup.id,
      date: new Date('2026-12-23'),
      lessonNumber: 1,
      cancelled: true,
    },
  });
  const eduHoliday = await db.eduHoliday.create({
    data: {
      organizationId,
      dateFrom: new Date('2026-12-24'),
      dateTo: new Date('2026-12-25'),
      title: 'Свято',
    },
  });
  const eduSettings = await db.eduSettings.create({ data: { organizationId } });
  const sportVenue = await db.sportVenue.create({ data: { organizationId, name: 'Басейн' } });
  const sportSection = await db.sportSection.create({ data: { organizationId, name: 'Плавання' } });
  const sportSession = await db.sportSession.create({
    data: {
      organizationId,
      sectionId: sportSection.id,
      venueId: sportVenue.id,
      weekday: 1,
      startTime: '10:00',
      endTime: '11:00',
    },
  });
  const sportChange = await db.sportChange.create({
    data: {
      organizationId,
      sessionId: sportSession.id,
      date: new Date('2026-12-23'),
      cancelled: true,
    },
  });
  const sportHoliday = await db.sportHoliday.create({
    data: {
      organizationId,
      dateFrom: new Date('2026-12-24'),
      dateTo: new Date('2026-12-25'),
      title: 'Змагання',
    },
  });
  const sportSettings = await db.sportSettings.create({ data: { organizationId } });
  const cultureVenue = await db.cultureVenue.create({
    data: { organizationId, name: 'Велика сцена' },
  });
  const cultureEvent = await db.cultureEvent.create({
    data: { organizationId, title: 'Лісова пісня' },
  });
  const cultureShow = await db.cultureShow.create({
    data: {
      organizationId,
      eventId: cultureEvent.id,
      venueId: cultureVenue.id,
      date: new Date('2026-12-24'),
      startTime: '18:00',
      endTime: '20:00',
    },
  });
  const cultureHoliday = await db.cultureHoliday.create({
    data: {
      organizationId,
      dateFrom: new Date('2026-12-24'),
      dateTo: new Date('2026-12-25'),
      title: 'Санітарні дні',
    },
  });
  const cultureSettings = await db.cultureSettings.create({ data: { organizationId } });
  const transportStop = await db.transportStop.create({
    data: { organizationId, name: 'Автовокзал' },
  });
  const transportRoute = await db.transportRoute.create({ data: { organizationId, name: '101' } });
  const transportDeparture = await db.transportDeparture.create({
    data: {
      organizationId,
      routeId: transportRoute.id,
      stopId: transportStop.id,
      days: 31,
      time: '12:30',
    },
  });
  const transportChange = await db.transportChange.create({
    data: {
      organizationId,
      departureId: transportDeparture.id,
      date: new Date('2026-12-24'),
      platform: '4',
    },
  });
  const transportHoliday = await db.transportHoliday.create({
    data: {
      organizationId,
      dateFrom: new Date('2026-12-24'),
      dateTo: new Date('2026-12-25'),
      title: 'Свято',
    },
  });
  const transportSettings = await db.transportSettings.create({ data: { organizationId } });
  const row = (model: string, key: Record<string, string>, change: object) => {
    rows[model] = { key, change };
  };
  row('Floor', { id: floor.id }, { name: 'hacked' });
  row('Doctor', { id: doctor.id }, { note: 'hacked' });
  row('Language', { id: language.id }, { name: 'hacked' });
  row('Screen', { id: screen.id }, { name: 'hacked' });
  row('ScreenGroup', { id: group.id }, { name: 'hacked' });
  row('Branch', { id: branch.id }, { name: 'hacked' });
  row('User', { id: user.id }, { name: 'hacked' });
  row('Session', { id: session.id }, { expiresAt: new Date('2030-01-01T00:00:00Z') });
  row('AuditLog', { id: journal.id }, { actor: 'hacked' });
  row('Settings', { id: settings.id }, { queue: { enabled: true } });
  row('OrganizationLogo', { organizationId }, { mime: 'image/webp' });
  row('OrganizationBackground', { organizationId }, { mime: 'image/png' });
  row('Entitlement', { id: entitlement.id }, { note: 'hacked' });
  row('Invitation', { id: invitation.id }, { role: 'admin' });
  row('WidgetKey', { id: widgetKey.id }, { label: 'hacked' });
  row('ApiKey', { id: apiKey.id }, { label: 'hacked' });
  row('MailTemplate', { id: mailTemplate.id }, { subject: 'hacked' });
  row(
    'OfflineNotifySettings',
    { organizationId: offlineSettings.organizationId },
    { enabled: false },
  );
  row('ScreenOfflineNotice', { id: offlineNotice.id }, { failures: 2 });
  row('CustomField', { id: customField.id }, { sortOrder: 99 });
  row('EduGroup', { id: eduGroup.id }, { name: 'hacked' });
  row('EduBell', { id: eduBell.id }, { endTime: '23:00' });
  row('EduLesson', { id: eduLesson.id }, { subject: 'hacked' });
  row('EduSubstitution', { id: eduSubstitution.id }, { note: 'hacked' });
  row('EduHoliday', { id: eduHoliday.id }, { title: 'hacked' });
  row('EduSettings', { id: eduSettings.id }, { swapParity: true });
  row('SportVenue', { id: sportVenue.id }, { name: 'hacked' });
  row('SportSection', { id: sportSection.id }, { name: 'hacked' });
  row('SportSession', { id: sportSession.id }, { coach: 'hacked' });
  row('SportChange', { id: sportChange.id }, { note: 'hacked' });
  row('SportHoliday', { id: sportHoliday.id }, { title: 'hacked' });
  row('SportSettings', { id: sportSettings.id }, { swapParity: true });
  row('CultureVenue', { id: cultureVenue.id }, { name: 'hacked' });
  row('CultureEvent', { id: cultureEvent.id }, { title: 'hacked' });
  row('CultureShow', { id: cultureShow.id }, { note: 'hacked' });
  row('CultureHoliday', { id: cultureHoliday.id }, { title: 'hacked' });
  row('CultureSettings', { id: cultureSettings.id }, { horizonDays: 5 });
  row('TransportStop', { id: transportStop.id }, { name: 'hacked' });
  row('TransportRoute', { id: transportRoute.id }, { name: 'hacked' });
  row('TransportDeparture', { id: transportDeparture.id }, { note: 'hacked' });
  row('TransportChange', { id: transportChange.id }, { note: 'hacked' });
  row('TransportHoliday', { id: transportHoliday.id }, { title: 'hacked' });
  row('TransportSettings', { id: transportSettings.id }, { pageSize: 20 });
  row('SupportTicket', { id: ticket.id }, { subject: 'hacked' });
  row('SupportMessage', { id: supportMessage.id }, { body: 'hacked' });
  row('SupportAttachment', { id: supportFile.id }, { name: 'hacked.png' });
  row('PasswordResetToken', { id: reset.id }, { usedAt: new Date('2030-01-01T00:00:00Z') });
});

afterAll(async () => {
  const where = { organizationId: { in: [orgs.a, orgs.b] } };
  await purgeAuditLog(db, [orgs.a, orgs.b]);
  await db.widgetKey.deleteMany({ where });
  await db.apiKey.deleteMany({ where });
  await db.customField.deleteMany({ where });
  await db.mailTemplate.deleteMany({ where });
  await db.screenOfflineNotice.deleteMany({ where });
  await db.supportTicket.deleteMany({ where });
  await db.offlineNotifySettings.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.screenGroup.deleteMany({ where });
  await db.entitlement.deleteMany({ where });
  await db.organizationLogo.deleteMany({ where });
  await db.organizationBackground.deleteMany({ where });
  await db.invitation.deleteMany({ where });
  await db.passwordResetToken.deleteMany({ where });
  await db.session.deleteMany({ where });
  await db.user.deleteMany({ where });
  await db.settings.deleteMany({ where });
  await db.screen.deleteMany({ where });
  await db.branch.deleteMany({ where });
  await db.doctor.deleteMany({ where });
  await db.language.deleteMany({ where });
  await db.floor.deleteMany({ where });
  await db.organization.deleteMany({ where: { id: { in: [orgs.a, orgs.b] } } });
  await db.$disconnect();
});

describe('cross-tenant isolation', () => {
  it('has a row of the other client for every client-owned model', () => {
    expect(Object.keys(rows).sort()).toEqual([...TENANT_MODELS].sort());
  });

  it.each([...TENANT_MODELS])('%s of another client is out of reach', async (model) => {
    const { key, change } = rows[model]!;
    const scoped = delegate(forOrganization(db, orgs.a, NOOP_HOOKS), model);
    const plain = delegate(db, model);
    const before = await plain.findUnique({ where: key });
    expect(before).not.toBeNull();

    expect(await scoped.findMany()).toEqual([]);
    expect(await scoped.findMany({ where: { organizationId: orgs.b } })).toEqual([]);
    expect(await scoped.findFirst({ where: key })).toBeNull();
    expect(await scoped.findUnique({ where: key })).toBeNull();
    expect(await scoped.count()).toBe(0);
    // A write is either refused (append-only, read-only) or matches nothing.
    const matched = (write: Promise<{ count: number }>) =>
      write.then(
        (r) => r.count,
        () => 0,
      );
    expect(await matched(scoped.updateMany({ where: key, data: change }))).toBe(0);
    await expect(scoped.update({ where: key, data: change })).rejects.toThrow();
    await expect(scoped.delete({ where: key })).rejects.toThrow();
    expect(await matched(scoped.deleteMany({ where: key }))).toBe(0);
    expect(await matched(scoped.deleteMany())).toBe(0);

    expect(await plain.findUnique({ where: key })).toEqual(before);
  });
});
