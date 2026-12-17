// The owner invitation of the platform (P1.17): the answer to "a new client has no owner".
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../../mail/index.js';
import { CLIENT_ORIGIN, errCode } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from './test-support.js';

const PASSWORD = 'Another-Long-Passw0rd';
let kit: ClientsKit;
let seq = 0;
const outbox = () => (kit.k.app.mailTransport as ConsoleTransport).outbox;
const tokenOf = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const owner = () => kit.as('owner');
// ADR 0038: the invitation of an owner needs a fresh authenticator code.
const invite = async (id: string, over: object = {}, who: 'owner' | 'manager' | null = 'owner') => {
  if (who) await kit.stepUp(who);
  return kit.as(who)('POST', `/clients/${id}/owner-invitation`, {
    email: `boss-${++seq}@example.org`,
    reason: 'new contract',
    ...over,
  });
};
const accept = (token: string, login = `pinv-boss-${++seq}`) =>
  kit.k.app.inject({
    method: 'POST',
    url: '/api/auth/invitations/accept',
    payload: { token, login, name: 'Власник', password: PASSWORD },
    headers: { origin: CLIENT_ORIGIN },
  });
const journal = (organizationId: string) =>
  kit.k.db.auditLog.findMany({
    where: { organizationId, actorType: 'platform', action: 'invitation.create' },
  });

beforeAll(async () => {
  kit = await makeClientsKit('pinv', { mail: { resetMinMs: 0 } });
}, 600_000);
afterAll(async () => {
  await kit.k.db.user.deleteMany({ where: { login: { startsWith: 'pinv-boss-' } } });
  await kit.close();
});

describe('POST /clients/:id/owner-invitation', () => {
  it('mails the invitation, journals it without the token and with a masked address', async () => {
    const id = await kit.client();
    outbox().length = 0;
    const res = await invite(id, { email: 'Olena.Boss@Example.org' });
    expect(res.statusCode, res.body).toBe(201);
    const issued = res.json() as {
      invitation: { role: string; email: string; status: string };
      delivery: string;
      devLink?: string;
    };
    expect(issued).toMatchObject({
      delivery: 'sent',
      invitation: { role: 'owner', email: 'olena.boss@example.org', status: 'active' },
    });
    expect(outbox()).toHaveLength(1);
    const token = tokenOf(outbox()[0]!.text);
    expect(issued.devLink).toContain(token);
    expect(res.body).not.toContain(`"${token}"`);

    const row = await kit.k.db.invitation.findFirstOrThrow({ where: { organizationId: id } });
    expect(row).toMatchObject({ role: 'owner', invitedByUserId: null });
    expect(row.invitedByPlatformUserId).toBeTruthy();
    expect(JSON.stringify(row)).not.toContain(token);

    const rows = await journal(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'new contract', entity: 'invitation' });
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain(token);
    expect(text).not.toContain('olena.boss@example.org');
    expect(text).toContain('o***@example.org');
  });

  it('is open to the manager too, but not to the anonymous', async () => {
    const id = await kit.client();
    expect((await invite(id, {}, 'manager')).statusCode).toBe(201);
    expect((await invite(await kit.client(), {}, null)).statusCode).toBe(401);
  });

  it('needs a reason and a valid address, and takes nothing else', async () => {
    const id = await kit.client();
    for (const over of [
      { reason: '' },
      { reason: undefined },
      { email: 'nope' },
      { email: undefined },
      { role: 'admin' },
      { organizationId: 'x' },
    ]) {
      const res = await invite(id, over);
      expect([JSON.stringify(over), res.statusCode]).toEqual([JSON.stringify(over), 400]);
    }
    expect(await kit.k.db.invitation.count({ where: { organizationId: id } })).toBe(0);
  });

  it('refuses a second open owner invitation and a clinic that already has an owner', async () => {
    const id = await kit.client();
    expect((await invite(id)).statusCode).toBe(201);
    const again = await invite(id);
    expect([again.statusCode, errCode(again)]).toEqual([409, 'owner_invitation_exists']);

    const withOwner = await kit.client();
    await kit.k.db.user.create({
      data: {
        organizationId: withOwner,
        login: `pinv-boss-existing-${++seq}`,
        passwordHash: 'x',
        role: 'owner',
      },
    });
    const refused = await invite(withOwner);
    expect([refused.statusCode, errCode(refused)]).toEqual([409, 'owner_exists']);
    expect(await journal(withOwner)).toHaveLength(0);
  });

  it('a lapsed owner invitation does not block a new one', async () => {
    const id = await kit.client();
    await invite(id);
    await kit.k.db.invitation.updateMany({
      where: { organizationId: id },
      data: { expiresAt: new Date(kit.k.now() - 1) },
    });
    expect((await invite(id)).statusCode).toBe(201);
  });

  it('answers 404 for an unknown or deleted client', async () => {
    expect((await invite('missing')).statusCode).toBe(404);
    const id = await kit.client();
    await kit.k.db.organization.update({ where: { id }, data: { deletedAt: new Date() } });
    expect((await invite(id)).statusCode).toBe(404);
  });

  it('the invited person becomes THE owner of that clinic, once', async () => {
    const id = await kit.client();
    outbox().length = 0;
    await invite(id);
    const token = tokenOf(outbox()[0]!.text);
    const login = `pinv-boss-${++seq}`;
    const res = await accept(token, login);
    expect(res.statusCode, res.body).toBe(201);
    expect(await kit.k.db.user.findUniqueOrThrow({ where: { login } })).toMatchObject({
      organizationId: id,
      role: 'owner',
    });
    expect((await accept(token)).statusCode).toBe(400);
    // The clinic has its owner now: another invitation is refused.
    expect(errCode(await invite(id))).toBe('owner_exists');
    // The card shows the owner at once.
    const card = (await owner()('GET', `/clients/${id}`)).json() as { owner?: { login: string } };
    expect(JSON.stringify(card)).toContain(login);
  });

  it('an owner appointed meanwhile wins: the late accept is refused and the link stays unspent', async () => {
    const id = await kit.client();
    outbox().length = 0;
    await invite(id);
    const token = tokenOf(outbox()[0]!.text);
    await kit.k.db.user.create({
      data: {
        organizationId: id,
        login: `pinv-boss-late-${++seq}`,
        passwordHash: 'x',
        role: 'owner',
      },
    });
    const res = await accept(token);
    expect([res.statusCode, errCode(res)]).toEqual([409, 'owner_exists']);
    expect(
      (await kit.k.db.invitation.findFirstOrThrow({ where: { organizationId: id } })).usedAt,
    ).toBeNull();
  });

  it('does not touch another clinic', async () => {
    const a = await kit.client();
    const b = await kit.client();
    await invite(a);
    expect(await kit.k.db.invitation.count({ where: { organizationId: b } })).toBe(0);
  });
});

const revokeFor = (id: string) =>
  kit.as('owner')('DELETE', `/clients/${id}/owner-invitation`, { reason: 'again' });

describe('DELETE /clients/:id/owner-invitation', () => {
  const revoke = (id: string, body: object = { reason: 'wrong address' }, who = 'owner' as const) =>
    kit.as(who)('DELETE', `/clients/${id}/owner-invitation`, body);

  it('withdraws the open invitation, journals it, and a new one can be sent at once', async () => {
    const id = await kit.client();
    outbox().length = 0;
    expect((await invite(id)).statusCode).toBe(201);
    const token = tokenOf(outbox()[0]!.text);
    const res = await revoke(id);
    expect(res.statusCode, res.body).toBe(204);
    expect((await accept(token)).statusCode).toBe(400);

    const rows = await kit.k.db.auditLog.findMany({
      where: { organizationId: id, actorType: 'platform', action: 'invitation.revoke' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reason: 'wrong address' });
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(JSON.stringify(rows[0])).toContain('***@example.org');

    expect((await invite(id)).statusCode).toBe(201);
  });

  it('answers 404 when nothing is open, for a used one and for an unknown client', async () => {
    const id = await kit.client();
    expect((await revoke(id)).statusCode).toBe(404);
    outbox().length = 0;
    await invite(id);
    expect((await accept(tokenOf(outbox()[0]!.text))).statusCode).toBe(201);
    expect((await revoke(id)).statusCode).toBe(404);
    expect((await revoke('no-such-client')).statusCode).toBe(404);
  });

  it('needs a reason, takes nothing else, and is for signed-in staff only', async () => {
    const id = await kit.client();
    await invite(id);
    expect((await revoke(id, {})).statusCode).toBe(400);
    expect((await revoke(id, { reason: 'x', extra: 1 })).statusCode).toBe(400);
    expect((await revoke(id, { reason: 'ok reason' }, 'manager' as never)).statusCode).toBe(204);
    expect(
      (await kit.as(null)('DELETE', `/clients/${id}/owner-invitation`, { reason: 'nope' }))
        .statusCode,
    ).toBe(401);
  });

  it('does not touch the invitation of another clinic', async () => {
    const a = await kit.client();
    const b = await kit.client();
    await invite(a);
    await invite(b);
    expect((await revoke(a)).statusCode).toBe(204);
    expect(await kit.k.db.invitation.count({ where: { organizationId: b, revokedAt: null } })).toBe(
      1,
    );
  });
});

describe('recipient limit', () => {
  it('limits the platform to five owner invitations a day per client', async () => {
    const id = await kit.client();
    for (let i = 0; i < 5; i++) {
      expect((await invite(id)).statusCode).toBe(201);
      expect((await revokeFor(id)).statusCode).toBe(204);
    }
    const res = await invite(id);
    expect([res.statusCode, errCode(res)]).toEqual([429, 'invitation_recipient_limited']);
    // Another client is not affected.
    expect((await invite(await kit.client())).statusCode).toBe(201);
  });

  it("a clinic administrator inviting an address does not block the platform's owner invitation", async () => {
    const id = await kit.client();
    const email = `target-${++seq}@example.org`;
    for (let i = 0; i < 12; i++)
      kit.k.app.invitationRecipients.record(`other-clinic-${i % 4}`, email);
    const res = await invite(id, { email });
    expect(res.statusCode, res.body).toBe(201);
  });

  it('names the platform in the mail, not a person', async () => {
    outbox().length = 0;
    await invite(await kit.client());
    expect(outbox()[0]!.text).toContain('Адміністрація платформи МедТабло запрошує');
  });
});
