// ДП-9 through the platform: a status set by hand writes to the owner of the clinic.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../mail/index.js';
import { makeClientsKit, type ClientsKit } from '../platform/clients/test-support.js';
import { endOfKyivDay, startOfKyivDay } from '../platform/clients/dates.js';

let kit: ClientsKit;
beforeAll(async () => {
  kit = await makeClientsKit('pnotice', { apiRateLimit: { read: 1e6, write: 1e6 } });
}, 600_000);
afterAll(async () => {
  await kit.k.db.user.deleteMany({ where: { organizationId: { in: kit.created } } });
  await kit.close();
});

describe('manual status change', () => {
  it('mails the owner when the platform suspends and then closes the access', async () => {
    const id = await kit.client();
    const { db, app } = kit.k;
    await db.user.create({
      data: {
        organizationId: id,
        login: `pnotice-owner-${id}`,
        passwordHash: 'x',
        role: 'owner',
        email: 'owner-pnotice@example.org',
        emailVerifiedAt: new Date(),
      },
    });
    await db.entitlement.deleteMany({ where: { organizationId: id } });
    const access = await db.entitlement.create({
      data: {
        organizationId: id,
        productCode: 'medical',
        limits: { screens: 1, branches: 1, users: 3 },
        startsAt: startOfKyivDay('2026-01-01'),
        endsAt: endOfKyivDay('2099-01-01'),
        status: 'active',
        createdBy: 'system',
      },
    });
    const outbox = (app.mailTransport as ConsoleTransport).outbox;
    const url = `/clients/${id}/entitlements/${access.id}`;

    const suspended = await kit.as('owner')('POST', `${url}/status`, {
      status: 'suspended',
      reason: 'test',
    });
    expect(suspended.statusCode).toBe(200);
    await app.accessNotifier.idle();
    expect(outbox.at(-1)).toMatchObject({ to: 'owner-pnotice@example.org', kind: 'access_expiry' });

    await kit.stepUp('owner');
    const { name } = await db.organization.findUniqueOrThrow({ where: { id } });
    const closed = await kit.as('owner')('POST', `${url}/close`, {
      confirmName: name,
      reason: 'test',
    });
    expect(closed.statusCode).toBe(200);
    await app.accessNotifier.idle();
    expect(outbox.at(-1)!.text).toContain('тривоги на табло більше не показуються');
    expect(outbox).toHaveLength(2);
  });
});
