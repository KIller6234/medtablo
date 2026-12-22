// СА-8 (ADR 0047): the support queue of the superadmin, the answers and the notes.
import { randomUUID } from 'node:crypto';
import { SUPPORT_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConsoleTransport } from '../../mail/index.js';
import { sharedUploadGate } from '../../support/gate.js';
import { errCode } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';

const TAG = `sup-${randomUUID().slice(0, 8)}`;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let c: ClientsKit;
let a: string;
let b: string;
let creatorA: string;

const outbox = () => (c.k.app.mailTransport as ConsoleTransport).outbox;

async function ticket(
  organizationId: string,
  subject: string,
  over: Record<string, unknown> = {},
  createdBy = 'someone',
): Promise<string> {
  // One minute before the fake clock of the kit, so an answer of the team is always the later message.
  const at = new Date(c.k.now() - 60_000);
  const t = await c.k.db.supportTicket.create({
    data: {
      organizationId,
      subject,
      createdBy,
      createdByName: 'Марія',
      createdAt: at,
      lastMessageAt: at,
      ...over,
    },
  });
  await c.k.db.supportMessage.create({
    data: {
      organizationId,
      ticketId: t.id,
      author: 'client',
      authorId: createdBy,
      authorName: 'Марія',
      body: `Текст ${subject}`,
      createdAt: at,
    },
  });
  return t.id;
}

beforeAll(async () => {
  c = await makeClientsKit('psupport');
  a = await c.client({ name: `${TAG} Альфа` });
  b = await c.client({ name: `${TAG} Бета` });
  const user = await c.k.db.user.create({
    data: {
      organizationId: a,
      login: `${TAG}-maria`,
      passwordHash: 'x',
      role: 'admin',
      email: `${TAG}-maria@example.org`,
      emailVerifiedAt: new Date(),
    },
  });
  creatorA = user.id;
}, 600_000);
afterAll(async () => {
  const where = { organizationId: { in: c.created } };
  await c.k.db.supportNote.deleteMany({ where });
  await c.k.db.supportTicket.deleteMany({ where });
  await c.k.db.user.deleteMany({ where });
  await c.close();
});

interface List {
  total: number;
  newCount: number;
  items: { id: string; subject: string; status: string; client: { id: string; name: string } }[];
}
const list = async (query: string, who: 'owner' | 'manager' = 'owner') => {
  const res = await c.as(who)('GET', `/support/tickets?${query}`);
  expect(res.statusCode).toBe(200);
  return res.json() as List;
};

describe('who may', () => {
  it('the owner and the manager read the queue and write; an anonymous visitor gets 401', async () => {
    const id = await ticket(a, `${TAG} права`);
    for (const who of ['owner', 'manager'] as const) {
      expect((await c.as(who)('GET', '/support/tickets')).statusCode, who).toBe(200);
      expect((await c.as(who)('GET', `/support/tickets/${id}`)).statusCode, who).toBe(200);
      expect(
        (await c.as(who)('PATCH', `/support/tickets/${id}`, { status: 'in_progress' })).statusCode,
      ).toBe(200);
    }
    for (const [method, url, payload] of [
      ['GET', '/support/tickets'],
      ['GET', `/support/tickets/${id}`],
      ['POST', `/support/tickets/${id}/reply`, { body: 'x' }],
      ['PATCH', `/support/tickets/${id}`, { status: 'resolved' }],
      ['POST', `/support/tickets/${id}/notes`, { body: 'x' }],
      ['GET', '/support/attachments/x'],
    ] as const) {
      const res = await c.as(null)(method as 'GET', url, payload);
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe('the queue', () => {
  it('lists the requests of every clinic with filters on status, clinic and search, and counts the new ones', async () => {
    const q = `${TAG}Q`;
    const t1 = await ticket(a, `${q} екран чорний`);
    const t2 = await ticket(b, `${q} розклад`, { status: 'waiting_client' });
    const t3 = await ticket(b, `${q} вирішене`, { status: 'resolved' });
    const all = await list(`search=${q}`);
    expect(all.items.map((i) => i.id).sort()).toEqual([t1, t2, t3].sort());
    expect(all.newCount).toBeGreaterThanOrEqual(1);
    expect((await list(`search=${q}&status=waiting_client`)).items.map((i) => i.id)).toEqual([t2]);
    expect((await list(`search=${q}&client=${a}`)).items.map((i) => i.id)).toEqual([t1]);
    expect(
      (await list(`search=${encodeURIComponent(`${q} ЕКРАН ЧОРНИЙ`)}`)).items.map((i) => i.id),
    ).toEqual([t1]);
    // The name of the clinic is searchable too; a LIKE wildcard is plain text.
    const byClinic = await list(`search=${encodeURIComponent(`${TAG} Бета`)}`);
    expect(byClinic.total).toBe(await c.k.db.supportTicket.count({ where: { organizationId: b } }));
    expect(byClinic.items.every((i) => i.client.id === b)).toBe(true);
    expect((await list('search=%25')).total).toBe(0);
    expect((await list(`search=${q}&pageSize=1&page=2`)).items).toHaveLength(1);
  });

  it('refuses unknown filters, a bad status and an oversized search', async () => {
    for (const q of ['status=new2', 'x=1', `search=${'a'.repeat(101)}`, 'page=0', 'client=a%20b']) {
      expect((await c.as('owner')('GET', `/support/tickets?${q}`)).statusCode, q).toBe(400);
    }
  });

  it('hides the requests of a deleted clinic and lists the clinics that have requests', async () => {
    const clinic = await c.client({ name: `${TAG} Видалений` });
    const id = await ticket(clinic, `${TAG} стара`);
    await c.k.db.organization.update({ where: { id: clinic }, data: { deletedAt: new Date() } });
    expect((await list(`search=${TAG}%20стара`)).total).toBe(0);
    expect((await c.as('owner')('GET', `/support/tickets/${id}`)).statusCode).toBe(404);
    const res = await c.as('manager')('GET', '/support/clients');
    const names = (res.json() as { items: { name: string }[] }).items.map((i) => i.name);
    expect(names).toContain(`${TAG} Альфа`);
    expect(names).not.toContain(`${TAG} Видалений`);
  });
});

describe('a request', () => {
  it('shows the messages with the real names of the team and the internal notes', async () => {
    const id = await ticket(a, `${TAG} деталі`);
    await c.as('owner')('POST', `/support/tickets/${id}/reply`, { body: 'Перевіряємо' });
    await c.as('manager')('POST', `/support/tickets/${id}/notes`, { body: 'Схоже на мережу' });
    const d = (await c.as('manager')('GET', `/support/tickets/${id}`)).json() as {
      ticket: { client: { name: string }; messageCount: number };
      messages: { author: string; authorName: string }[];
      notes: { body: string; authorName: string }[];
    };
    expect(d.ticket.client.name).toBe(`${TAG} Альфа`);
    expect(d.ticket.messageCount).toBe(2);
    expect(d.messages.map((m) => m.author)).toEqual(['client', 'team']);
    expect(d.messages[1]!.authorName).toBe('owner');
    expect(d.notes).toEqual([
      expect.objectContaining({ body: 'Схоже на мережу', authorName: 'manager' }),
    ]);
  });

  it('answers 404 for an unknown request and for a malformed id', async () => {
    expect((await c.as('owner')('GET', '/support/tickets/nope')).statusCode).toBe(404);
    expect((await c.as('owner')('GET', '/support/tickets/a%20b')).statusCode).toBe(400);
  });
});

describe('an answer of the team', () => {
  it('moves the request to "waiting for the client" by default, counts the message and journals it without the text', async () => {
    const id = await ticket(a, `${TAG} відповідь`);
    outbox().length = 0;
    const res = await c.as('manager')('POST', `/support/tickets/${id}/reply`, {
      body: 'Таємний текст відповіді',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'waiting_client', mail: 'sent' });
    const row = await c.k.db.supportTicket.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ status: 'waiting_client', lastMessageBy: 'team', messageCount: 2 });
    const audit = await c.k.db.auditLog.findMany({
      where: { entityId: id, action: 'support.reply' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorType: 'platform', organizationId: a });
    expect(JSON.stringify(audit)).not.toContain('Таємний');
  });

  it('may set the status at once: in work or resolved', async () => {
    const id = await ticket(a, `${TAG} статус`);
    await c.as('owner')('POST', `/support/tickets/${id}/reply`, {
      body: 'Готово',
      status: 'resolved',
    });
    expect((await c.k.db.supportTicket.findUniqueOrThrow({ where: { id } })).status).toBe(
      'resolved',
    );
    expect(
      (await c.as('owner')('POST', `/support/tickets/${id}/reply`, { body: 'x', status: 'new' }))
        .statusCode,
    ).toBe(400);
  });

  it('mails the author: no text of the answer, no link but the cabinet, the subject cannot become a link', async () => {
    const id = await ticket(a, `${TAG} www.evil.example http://x.test a@b.test`, {}, creatorA);
    outbox().length = 0;
    await c.as('owner')('POST', `/support/tickets/${id}/reply`, {
      body: 'СЕКРЕТНИЙ ТЕКСТ ВІДПОВІДІ',
    });
    expect(outbox()).toHaveLength(1);
    const mail = outbox()[0]!;
    expect(mail).toMatchObject({ to: `${TAG}-maria@example.org`, kind: 'support_reply' });
    expect(mail.text).not.toContain('СЕКРЕТНИЙ');
    expect(mail.text).not.toMatch(/www\.evil|http:\/\/x\.test|a@b\.test/);
    expect(mail.text).toContain('Підтримка чекає вашої відповіді');
    expect(mail.text).toContain('https://boards.example.org/organization/');
    expect(mail.subject).not.toContain('evil');
  });

  it('falls back to the administrators with a confirmed address, and says so when there is nobody', async () => {
    const id = await ticket(a, `${TAG} запасний`, {}, 'gone-user');
    outbox().length = 0;
    await c.as('owner')('POST', `/support/tickets/${id}/reply`, { body: 'x' });
    expect(outbox().map((m) => m.to)).toEqual([`${TAG}-maria@example.org`]);
    const none = await ticket(b, `${TAG} ніхто`);
    outbox().length = 0;
    const res = await c.as('owner')('POST', `/support/tickets/${none}/reply`, { body: 'x' });
    expect(res.json()).toMatchObject({ mail: 'none' });
    expect(outbox()).toHaveLength(0);
  });

  it('keeps the answer when the mail fails', async () => {
    const id = await ticket(a, `${TAG} збій`, {}, creatorA);
    const transport = c.k.app.mailTransport;
    const original = transport.send.bind(transport);
    transport.send = async () => {
      throw new Error('smtp down');
    };
    try {
      const res = await c.as('owner')('POST', `/support/tickets/${id}/reply`, { body: 'x' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ mail: 'failed' });
    } finally {
      transport.send = original;
    }
    expect(await c.k.db.supportMessage.count({ where: { ticketId: id, author: 'team' } })).toBe(1);
  });

  it('shares the cap on uploads decoded at once: 503 with Retry-After, and no answer stored', async () => {
    const id = await ticket(a, `${TAG} шлюз`);
    const held = [sharedUploadGate.enter(), sharedUploadGate.enter(), sharedUploadGate.enter()];
    try {
      const res = await c.as('owner')('POST', `/support/tickets/${id}/reply`, {
        body: 'x',
        attachments: [
          {
            name: 'a.png',
            data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString(
              'base64',
            ),
          },
        ],
      });
      expect(res.statusCode).toBe(503);
      expect(res.headers['retry-after']).toBe('5');
    } finally {
      for (const release of held) release();
    }
    expect(await c.k.db.supportMessage.count({ where: { ticketId: id, author: 'team' } })).toBe(0);
  });

  it('takes files by the same strict rules and refuses a hostile one without storing the answer', async () => {
    const id = await ticket(a, `${TAG} файли`);
    const bad = await c.as('owner')('POST', `/support/tickets/${id}/reply`, {
      body: 'x',
      attachments: [
        { name: 'a.png', data: Buffer.from('<svg onload=alert(1)>').toString('base64') },
      ],
    });
    expect(bad.statusCode).toBe(415);
    expect(await c.k.db.supportMessage.count({ where: { ticketId: id, author: 'team' } })).toBe(0);
    const ok = await c.as('owner')('POST', `/support/tickets/${id}/reply`, {
      body: 'x',
      attachments: [{ name: 'схема.exe', data: PNG.toString('base64') }],
    });
    expect(ok.statusCode).toBe(200);
    const d = (await c.as('owner')('GET', `/support/tickets/${id}`)).json() as {
      messages: { attachments: { id: string; name: string }[] }[];
    };
    const att = d.messages.flatMap((m) => m.attachments)[0]!;
    expect(att.name).toBe('схема.png');
    const file = await c.as('manager')('GET', `/support/attachments/${att.id}`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(PNG)).toBe(true);
    expect(String(file.headers['content-disposition'])).toMatch(/^attachment;/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    // The superadmin zone has its own policy; the lock of a downloaded file must win over it.
    expect(file.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect((await c.as('manager')('GET', '/support/attachments/unknown')).statusCode).toBe(404);
  });

  it('refuses a message beyond the limit of the request', async () => {
    const id = await ticket(a, `${TAG} повний`, { messageCount: SUPPORT_LIMITS.messagesPerTicket });
    const res = await c.as('owner')('POST', `/support/tickets/${id}/reply`, { body: 'x' });
    expect(res.statusCode).toBe(400);
    expect(errCode(res)).toBe('support_ticket_full');
  });

  it('refuses an empty answer, a long one, an unknown field and the control characters', async () => {
    const id = await ticket(a, `${TAG} вхід`);
    for (const body of [
      { body: '' },
      { body: 'a'.repeat(SUPPORT_LIMITS.body.max + 1) },
      { body: 'x', extra: 1 },
      { body: 'a\u202Eb' },
      {},
    ]) {
      expect((await c.as('owner')('POST', `/support/tickets/${id}/reply`, body)).statusCode).toBe(
        400,
      );
    }
    expect(
      (await c.as('owner')('POST', '/support/tickets/nope/reply', { body: 'x' })).statusCode,
    ).toBe(404);
  });
});

describe('status and notes', () => {
  it('changes the status with a journal row, and does nothing when it is the same', async () => {
    const id = await ticket(a, `${TAG} зміна`);
    const first = await c.as('owner')('PATCH', `/support/tickets/${id}`, { status: 'in_progress' });
    expect(first.json()).toEqual({ status: 'in_progress', changed: true });
    const again = await c.as('owner')('PATCH', `/support/tickets/${id}`, { status: 'in_progress' });
    expect(again.json()).toEqual({ status: 'in_progress', changed: false });
    const rows = await c.k.db.auditLog.findMany({
      where: { entityId: id, action: 'support.status' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ before: { status: 'new' }, after: { status: 'in_progress' } });
    for (const status of ['new', 'closed', 5]) {
      expect((await c.as('owner')('PATCH', `/support/tickets/${id}`, { status })).statusCode).toBe(
        400,
      );
    }
  });

  it('keeps notes inside the platform: stored with the author, journalled without the text', async () => {
    const id = await ticket(a, `${TAG} нотатка`);
    const res = await c.as('manager')('POST', `/support/tickets/${id}/notes`, {
      body: 'ВНУТРІШНЄ',
    });
    expect(res.statusCode).toBe(201);
    expect(await c.k.db.supportNote.count({ where: { ticketId: id } })).toBe(1);
    const rows = await c.k.db.auditLog.findMany({
      where: { entityId: id, action: 'support.note' },
    });
    expect(JSON.stringify(rows)).not.toContain('ВНУТРІШНЄ');
    expect(
      (await c.as('manager')('POST', `/support/tickets/${id}/notes`, { body: '' })).statusCode,
    ).toBe(400);
    expect(
      (
        await c.as('manager')('POST', `/support/tickets/${id}/notes`, {
          body: 'a'.repeat(SUPPORT_LIMITS.note.max + 1),
        })
      ).statusCode,
    ).toBe(400);
  });
});
