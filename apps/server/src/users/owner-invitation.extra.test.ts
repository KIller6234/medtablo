// Extra edge cases of the owner invitation of the platform (P1.17): parallel invites, hostile
// addresses, a closed clinic, an accept racing a second owner, nothing leaking into the journal.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsoleTransport } from '../mail/index.js';
import { CLIENT_ORIGIN, errCode } from '../platform/test-kit.js';
import { makeClientsKit, type ClientsKit } from '../platform/clients/test-support.js';

const PASSWORD = 'Another-Long-Passw0rd';
let kit: ClientsKit;
let seq = 0;
const outbox = () => (kit.k.app.mailTransport as ConsoleTransport).outbox;
const tokenOf = (text: string) => /token=([A-Za-z0-9_-]+)/.exec(text)?.[1] ?? '';
const invite = async (id: string, over: object = {}) => {
  await kit.stepUp('owner'); // ADR 0038
  return kit.as('owner')('POST', `/clients/${id}/owner-invitation`, {
    email: `pinx-boss-${++seq}@example.org`,
    reason: 'new contract',
    ...over,
  });
};
const accept = (token: string, login = `pinx-boss-${++seq}`) =>
  kit.k.app.inject({
    method: 'POST',
    url: '/api/auth/invitations/accept',
    payload: { token, login, name: 'Власник', password: PASSWORD },
    headers: { origin: CLIENT_ORIGIN },
  });

beforeAll(async () => {
  kit = await makeClientsKit('pinx', { mail: { resetMinMs: 0 } });
}, 600_000);
afterAll(async () => {
  await kit.k.db.user.deleteMany({ where: { login: { startsWith: 'pinx-boss-' } } });
  await kit.close();
});

describe('owner invitation edge cases', () => {
  it('two simultaneous invitations of one clinic make exactly one open invitation', async () => {
    const id = await kit.client();
    outbox().length = 0;
    const res = await Promise.all([invite(id), invite(id)]);
    const codes = res.map((r) => r.statusCode).sort();
    expect(codes, res.map((r) => r.body).join('|')).toEqual([201, 409]);
    expect(errCode(res.find((r) => r.statusCode === 409)!)).toBe('owner_invitation_exists');
    expect(await kit.k.db.invitation.count({ where: { organizationId: id, role: 'owner' } })).toBe(
      1,
    );
    expect(outbox()).toHaveLength(1);
  });

  it('two different owners invited at once to different addresses still make one owner', async () => {
    const id = await kit.client();
    // Open the slot twice by force (as if an older invitation had been lost) and accept in parallel.
    await invite(id);
    const first = tokenOf(outbox().at(-1)!.text);
    await kit.k.db.invitation.updateMany({
      where: { organizationId: id },
      data: { expiresAt: new Date(kit.k.now() - 1) },
    });
    await invite(id);
    const second = tokenOf(outbox().at(-1)!.text);
    const res = await Promise.all([accept(first), accept(second)]);
    expect(await kit.k.db.user.count({ where: { organizationId: id, role: 'owner' } })).toBe(1);
    expect(res.filter((r) => r.statusCode === 201)).toHaveLength(1);
  });

  it.each([
    ['CRLF injection', 'boss@example.org\r\nBcc: evil@example.org'],
    ['spaces inside', 'bo ss@example.org'],
    ['no at sign', 'boss.example.org'],
    ['empty', ''],
  ])('refuses %s and creates nothing', async (_n, value) => {
    const id = await kit.client();
    outbox().length = 0;
    const res = await invite(id, { email: value });
    expect(res.statusCode).toBe(400);
    expect(outbox()).toHaveLength(0);
    expect(await kit.k.db.invitation.count({ where: { organizationId: id } })).toBe(0);
  });

  it('writes the same lower-case address whatever the case and padding', async () => {
    const id = await kit.client();
    const res = await invite(id, { email: '  Boss.PINX@Example.ORG ' });
    expect(res.statusCode, res.body).toBe(201);
    const row = await kit.k.db.invitation.findFirstOrThrow({ where: { organizationId: id } });
    expect(row.email).toBe('boss.pinx@example.org');
  });

  it('a revoked-by-expiry owner link cannot be used even if its row is still listed', async () => {
    const id = await kit.client();
    outbox().length = 0;
    await invite(id);
    const token = tokenOf(outbox()[0]!.text);
    await kit.k.db.invitation.updateMany({
      where: { organizationId: id },
      data: { expiresAt: new Date(kit.k.now()) }, // exactly now
    });
    const res = await accept(token);
    expect([res.statusCode, errCode(res)]).toEqual([400, 'invalid_invitation']);
    expect(await kit.k.db.user.count({ where: { organizationId: id } })).toBe(0);
  });

  it('keeps the token and the full address out of the platform journal', async () => {
    const id = await kit.client();
    outbox().length = 0;
    const mail = `pinx-boss-${++seq}@example.org`;
    await invite(id, { email: mail });
    const token = tokenOf(outbox()[0]!.text);
    const rows = await kit.k.db.auditLog.findMany({ where: { organizationId: id } });
    const text = JSON.stringify(rows);
    expect(text).not.toContain(token);
    expect(text).not.toContain(mail);
    expect(text).toContain('invitation.create');
  });

  it('a rejected invitation of a deleted clinic leaves no mail', async () => {
    const id = await kit.client();
    await kit.k.db.organization.update({ where: { id }, data: { deletedAt: new Date() } });
    outbox().length = 0;
    expect((await invite(id)).statusCode).toBe(404);
    expect(outbox()).toHaveLength(0);
  });
});
