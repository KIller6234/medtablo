// КК-7 (ADR 0047): the cabinet side of the support requests and the help articles.
import { SUPPORT_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { purgeAuditLog } from '../../../../tests/support/purge-platform-audit.js';
import { READ_ONLY_EXEMPT } from '../access-mode.js';
import { supportVerdict } from '../auth/impersonation-policy.js';
import { errCode, makeKit, type Kit } from '../screens/test-kit.js';
import { sharedUploadGate } from './gate.js';

let k: Kit;
const TICKETS = '/api/support/tickets';
const both = () => ({ organizationId: { in: [k.ids.org, k.ids.other] } });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const file = (name = 'screen.png', bytes: Buffer = PNG) => ({
  name,
  data: bytes.toString('base64'),
});
const base = { subject: 'Екран не показує розклад', category: 'screens', body: 'Чорний екран.' };

interface Detail {
  ticket: { id: string; status: string; lastMessageBy: string; createdByName: string };
  messages: {
    id: string;
    author: string;
    authorName: string | null;
    body: string;
    attachments: { id: string; name: string; mime: string; bytes: number }[];
  }[];
}
const create = async (who = 'admin', payload: object = base) =>
  k.call('POST', TICKETS, who, payload);
const idOf = (res: { json(): unknown }) => (res.json() as { id: string }).id;
const detail = async (id: string, who = 'admin') =>
  (await k.call('GET', `${TICKETS}/${id}`, who)).json() as Detail;
const userId = async (login: string) =>
  (await k.db.user.findFirstOrThrow({ where: { login: `sup-${login}` } })).id;
const ago = (ms: number) => new Date(k.clock.now() - ms);
const seed = async (organizationId: string, createdBy: string, n: number, over: object = {}) => {
  for (let i = 0; i < n; i += 1) {
    const t = await k.db.supportTicket.create({
      data: {
        organizationId,
        subject: `Старе ${i}`,
        createdBy,
        createdByName: 'x',
        createdAt: ago(10 * 60_000),
        lastMessageAt: ago(10 * 60_000),
        ...over,
      },
    });
    await k.db.supportMessage.create({
      data: {
        organizationId,
        ticketId: t.id,
        author: 'client',
        authorId: createdBy,
        authorName: 'x',
        body: 'x',
        createdAt: ago(10 * 60_000),
      },
    });
  }
};

beforeAll(async () => {
  k = await makeKit({ prefix: 'sup' });
}, 600_000);
beforeEach(async () => {
  // The burst limit of a user is per minute and the test clock is fixed: move it past the window.
  k.clock.advance(61_000);
  await k.db.supportNote.deleteMany({ where: both() });
  await k.db.supportTicket.deleteMany({ where: both() });
  await k.db.kbArticle.deleteMany({ where: { slug: { startsWith: 'sup-' } } });
});
afterAll(async () => {
  await k.db.supportNote.deleteMany({ where: both() });
  await k.db.supportTicket.deleteMany({ where: both() });
  await k.db.kbArticle.deleteMany({ where: { slug: { startsWith: 'sup-' } } });
  await purgeAuditLog(k.db, [k.ids.org, k.ids.other]);
  await k.close();
});

describe('who may', () => {
  it('only the administrator: anonymous 401, editor and viewer 403 on every route', async () => {
    const id = idOf(await create());
    const routes: [string, string, object?][] = [
      ['GET', TICKETS],
      ['POST', TICKETS, base],
      ['GET', `${TICKETS}/${id}`],
      ['POST', `${TICKETS}/${id}/messages`, { body: 'x' }],
      ['GET', '/api/support/attachments/x'],
    ];
    for (const [method, url, payload] of routes) {
      expect(
        (await k.call(method as 'GET', url, undefined, payload)).statusCode,
        `anon ${url}`,
      ).toBe(401);
      for (const who of ['editor', 'viewer']) {
        const res = await k.call(method as 'GET', url, who, payload);
        expect(res.statusCode, `${who} ${method} ${url}`).toBe(403);
      }
    }
    expect((await k.call('GET', TICKETS, 'admin2')).statusCode).toBe(200);
  });

  it("never in a support session: the team does not write to itself on the clinic's behalf", () => {
    expect(supportVerdict('POST', '/api/support/tickets')).toBe('forbidden');
    expect(supportVerdict('POST', '/api/support/tickets/:id/messages')).toBe('forbidden');
    // Reading is never restricted.
    expect(supportVerdict('GET', '/api/support/tickets')).toBe('allowed');
  });

  it('stays open in a read-only cabinet: a clinic whose access ended can still write to support', () => {
    expect(READ_ONLY_EXEMPT.has('POST /api/support/tickets')).toBe(true);
    expect(READ_ONLY_EXEMPT.has('POST /api/support/tickets/:id/messages')).toBe(true);
  });
});

describe('a new request', () => {
  it('is created as "new", with the first message, and listed for every administrator of the clinic', async () => {
    const res = await create();
    expect(res.statusCode).toBe(201);
    const d = await detail(idOf(res), 'admin2');
    expect(d.ticket).toMatchObject({ status: 'new', lastMessageBy: 'client' });
    expect(d.messages).toHaveLength(1);
    expect(d.messages[0]).toMatchObject({ author: 'client', body: 'Чорний екран.' });
    const list = (await k.call('GET', TICKETS, 'admin2')).json() as { items: { id: string }[] };
    expect(list.items.map((t) => t.id)).toEqual([idOf(res)]);
  });

  it('keeps clinics apart: no list, no detail, no reply, no file of the other clinic', async () => {
    const id = idOf(await create('admin', { ...base, attachments: [file()] }));
    const fileId = (await detail(id)).messages[0]!.attachments[0]!.id;
    expect(((await k.call('GET', TICKETS, 'other')).json() as { items: unknown[] }).items).toEqual(
      [],
    );
    expect((await k.call('GET', `${TICKETS}/${id}`, 'other')).statusCode).toBe(404);
    expect(
      (await k.call('POST', `${TICKETS}/${id}/messages`, 'other', { body: 'x' })).statusCode,
    ).toBe(404);
    expect((await k.call('GET', `/api/support/attachments/${fileId}`, 'other')).statusCode).toBe(
      404,
    );
    expect((await k.call('GET', `/api/support/attachments/${fileId}`, 'admin')).statusCode).toBe(
      200,
    );
    expect(await k.db.supportMessage.count({ where: { ticketId: id } })).toBe(1);
  });

  it('refuses bad input: short subject, empty text, unknown category, extra field, control characters', async () => {
    for (const bad of [
      { ...base, subject: 'ab' },
      { ...base, subject: 'a'.repeat(151) },
      { ...base, body: '   ' },
      { ...base, body: 'a'.repeat(SUPPORT_LIMITS.body.max + 1) },
      { ...base, category: 'billing' },
      { ...base, status: 'resolved' },
      { ...base, subject: 'a\u202Eb c' },
      { ...base, body: 'x\u0000y' },
      { subject: base.subject },
    ]) {
      const res = await create('admin', bad);
      expect(res.statusCode, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
    expect(await k.db.supportTicket.count({ where: both() })).toBe(0);
  });

  it('keeps text as text: a tag in the subject and the text is stored and returned unchanged', async () => {
    const id = idOf(
      await create('admin', { ...base, subject: '<img src=x onerror=alert(1)>', body: '<b>x</b>' }),
    );
    const d = await detail(id);
    expect(d.messages[0]!.body).toBe('<b>x</b>');
  });

  it('journals the creation without the subject or the text', async () => {
    const id = idOf(await create());
    await k.app.auditIdle();
    const rows = await k.db.auditLog.findMany({
      where: { organizationId: k.ids.org, action: 'support.ticket_create', entityId: id },
    });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('Чорний екран');
    expect(JSON.stringify(rows)).not.toContain('Екран не показує');
  });
});

describe('statuses', () => {
  const set = (id: string, status: string) =>
    k.db.supportTicket.update({ where: { id }, data: { status } });
  const reply = async (id: string, who = 'admin') =>
    k.call('POST', `${TICKETS}/${id}/messages`, who, { body: 'Ще одне повідомлення' });

  it('a reply of the clinic: waiting_client -> in_progress, resolved -> new (reopened), the others stay', async () => {
    const id = idOf(await create());
    for (const [from, to] of [
      ['new', 'new'],
      ['in_progress', 'in_progress'],
      ['waiting_client', 'in_progress'],
      ['resolved', 'new'],
    ] as const) {
      await set(id, from);
      expect((await reply(id)).statusCode, from).toBe(201);
      expect((await detail(id)).ticket.status, from).toBe(to);
    }
    const d = await detail(id);
    expect(d.messages).toHaveLength(5);
    expect(d.ticket.lastMessageBy).toBe('client');
  });

  it('names the author of each message and shows the team without a name', async () => {
    const id = idOf(await create());
    await k.db.supportMessage.create({
      data: {
        organizationId: k.ids.org,
        ticketId: id,
        author: 'team',
        authorId: 'pu1',
        authorName: 'Олена Підтримка',
        body: 'Перезавантажте екран.',
      },
    });
    await k.db.supportNote.create({
      data: {
        organizationId: k.ids.org,
        ticketId: id,
        authorId: 'pu1',
        authorName: 'Олена',
        body: 'ВНУТРІШНЯ нотатка',
      },
    });
    const res = await k.call('GET', `${TICKETS}/${id}`, 'admin');
    const d = res.json() as Detail;
    expect(d.messages.map((m) => [m.author, m.authorName])).toEqual([
      ['client', expect.any(String)],
      ['team', null],
    ]);
    expect(res.body).not.toContain('Олена');
    expect(res.body).not.toContain('ВНУТРІШНЯ');
  });

  it('refuses a message beyond the limit of the request', async () => {
    const id = idOf(await create());
    await k.db.supportTicket.update({
      where: { id },
      data: { messageCount: SUPPORT_LIMITS.messagesPerTicket },
    });
    const res = await reply(id);
    expect(res.statusCode).toBe(400);
    expect(errCode(res)).toBe('support_ticket_full');
  });
});

describe('attachments', () => {
  it('stores a PNG, lists it without bytes and hands it out only as a download', async () => {
    const id = idOf(await create('admin', { ...base, attachments: [file('Знімок.jpg')] }));
    const d = await detail(id);
    const a = d.messages[0]!.attachments[0]!;
    // The name follows the DETECTED type, not the extension that was sent.
    expect(a).toMatchObject({ name: 'Знімок.png', mime: 'image/png', bytes: PNG.length });
    expect(JSON.stringify(d)).not.toContain('"data"');
    const res = await k.call('GET', `/api/support/attachments/${a.id}`, 'admin');
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(PNG)).toBe(true);
    expect(res.headers['content-type']).toBe('image/png');
    expect(String(res.headers['content-disposition'])).toMatch(/^attachment; filename=/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(String(res.headers['cache-control'])).toContain('no-store');
  });

  it('decides by the bytes: SVG or HTML named .png is refused and nothing is created', async () => {
    for (const bytes of [
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
      Buffer.from('<html><script>alert(1)</script></html>'),
      Buffer.from('MZ\x90\x00'),
    ]) {
      const res = await create('admin', { ...base, attachments: [file('x.png', bytes)] });
      expect(res.statusCode).toBe(415);
      expect(errCode(res)).toBe('attachment_type');
    }
    expect(await k.db.supportTicket.count({ where: both() })).toBe(0);
    expect(await k.db.supportAttachment.count({ where: both() })).toBe(0);
  });

  it('accepts a PDF, refuses a fourth file and a file over 2 MiB', async () => {
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n');
    expect(
      (await create('admin', { ...base, attachments: [file('a.pdf', pdf), file(), file()] }))
        .statusCode,
    ).toBe(201);
    const four = await create('admin', { ...base, attachments: [file(), file(), file(), file()] });
    expect(four.statusCode).toBe(400);
    const big = Buffer.alloc(SUPPORT_LIMITS.attachment.maxBytes + 1);
    PNG.copy(big);
    const over = await create('admin', { ...base, attachments: [file('big.png', big)] });
    expect(over.statusCode).toBe(413);
    expect(await k.db.supportTicket.count({ where: both() })).toBe(1);
  });

  it('accepts three files of 2 MiB in one message', async () => {
    const full = Buffer.alloc(SUPPORT_LIMITS.attachment.maxBytes);
    PNG.copy(full);
    const res = await create('admin', {
      ...base,
      attachments: [file('a.png', full), file('b.png', full), file('c.png', full)],
    });
    expect(res.statusCode).toBe(201);
  });

  it('keeps the total volume of one clinic under the quota', async () => {
    const id = idOf(await create());
    const message = await k.db.supportMessage.findFirstOrThrow({ where: { ticketId: id } });
    const chunk = Buffer.alloc(SUPPORT_LIMITS.attachment.maxBytes);
    PNG.copy(chunk);
    const rows = Math.floor(SUPPORT_LIMITS.attachment.orgBytes / chunk.length);
    for (let i = 0; i < rows; i += 1) {
      await k.db.supportAttachment.create({
        data: {
          organizationId: k.ids.org,
          ticketId: id,
          messageId: message.id,
          name: `f${i}.png`,
          mime: 'image/png',
          bytes: chunk.length,
          sha256: 'x',
          data: chunk,
        },
      });
    }
    const res = await k.call('POST', `${TICKETS}/${id}/messages`, 'admin', {
      body: 'ще',
      attachments: [file()],
    });
    expect(res.statusCode).toBe(413);
    expect(errCode(res)).toBe('support_quota');
    // The other clinic has its own quota, and a message without files is still fine.
    expect((await create('other', { ...base, attachments: [file()] })).statusCode).toBe(201);
    expect(
      (await k.call('POST', `${TICKETS}/${id}/messages`, 'admin', { body: 'без файлів' }))
        .statusCode,
    ).toBe(201);
  }, 60_000);
});

describe('limits against spam', () => {
  it('more than 20 writes a minute from one user get 429 whatever they carry', async () => {
    let last = 0;
    for (let i = 0; i < 21; i += 1) last = (await create('admin2', { subject: 'x' })).statusCode;
    expect(last).toBe(429);
    k.clock.advance(61_000);
    expect((await create('admin2', { subject: 'x' })).statusCode).toBe(400);
  });

  it('a user may open 5 requests an hour; the 6th is refused until the hour has passed', async () => {
    await seed(k.ids.org, await userId('admin'), SUPPORT_LIMITS.perHour.ticketsUser, {
      status: 'resolved',
    });
    const res = await create('admin');
    expect(res.statusCode).toBe(429);
    expect(errCode(res)).toBe('support_rate_limited');
    // Another administrator of the same clinic has his own allowance.
    expect((await create('admin2')).statusCode).toBe(201);
    await k.db.supportTicket.updateMany({
      where: { organizationId: k.ids.org },
      data: { createdAt: ago(61 * 60_000) },
    });
    await k.db.supportMessage.updateMany({
      where: { organizationId: k.ids.org },
      data: { createdAt: ago(61 * 60_000) },
    });
    expect((await create('admin')).statusCode).toBe(201);
  });

  it('a clinic may open 10 requests an hour, however many users it has', async () => {
    await seed(k.ids.org, await userId('admin'), 5, { status: 'resolved' });
    await seed(k.ids.org, await userId('admin2'), 5, { status: 'resolved' });
    const res = await create('admin2');
    expect(res.statusCode).toBe(429);
    expect((await create('other')).statusCode).toBe(201);
  });

  it('a user may write 20 messages an hour', async () => {
    const id = idOf(await create());
    const me = await userId('admin');
    for (let i = 0; i < SUPPORT_LIMITS.perHour.messagesUser - 1; i += 1) {
      await k.db.supportMessage.create({
        data: {
          organizationId: k.ids.org,
          ticketId: id,
          author: 'client',
          authorId: me,
          authorName: 'x',
          body: 'x',
          createdAt: ago(60_000),
        },
      });
    }
    const res = await k.call('POST', `${TICKETS}/${id}/messages`, 'admin', { body: 'ще' });
    expect(res.statusCode).toBe(429);
    expect(errCode(res)).toBe('support_rate_limited');
  });

  it('a clinic may have 30 open requests', async () => {
    await seed(k.ids.org, 'someone', SUPPORT_LIMITS.openPerOrg, { createdAt: ago(5 * 3600_000) });
    await k.db.supportMessage.updateMany({
      where: { organizationId: k.ids.org },
      data: { createdAt: ago(5 * 3600_000) },
    });
    const res = await create('admin');
    expect(res.statusCode).toBe(429);
    expect(errCode(res)).toBe('support_open_limit');
    // Resolved requests do not count.
    await k.db.supportTicket.updateMany({
      where: { organizationId: k.ids.org },
      data: { status: 'resolved' },
    });
    expect((await create('admin')).statusCode).toBe(201);
  });
});

describe('limits that protect the clinic and the process', () => {
  it('reopening a resolved request needs room among the open ones, like a new request', async () => {
    const id = idOf(await create('admin'));
    await k.db.supportTicket.update({ where: { id }, data: { status: 'resolved' } });
    await seed(k.ids.org, 'someone', SUPPORT_LIMITS.openPerOrg, { createdAt: ago(5 * 3600_000) });
    const res = await k.call('POST', `${TICKETS}/${id}/messages`, 'admin', { body: 'Знову' });
    expect(res.statusCode).toBe(429);
    expect(errCode(res)).toBe('support_open_limit');
    expect((await detail(id)).ticket.status).toBe('resolved');
    // A message into a request that is not resolved is not a reopening.
    await k.db.supportTicket.update({ where: { id }, data: { status: 'in_progress' } });
    expect(
      (await k.call('POST', `${TICKETS}/${id}/messages`, 'admin', { body: 'Ще' })).statusCode,
    ).toBe(201);
  });

  it('a clinic has at most 500 requests in all, resolved ones too, with a clear message', async () => {
    await seed(k.ids.org, 'someone', SUPPORT_LIMITS.totalPerOrg, {
      status: 'resolved',
      createdAt: ago(5 * 3600_000),
    });
    await k.db.supportMessage.updateMany({
      where: { organizationId: k.ids.org },
      data: { createdAt: ago(5 * 3600_000) },
    });
    const res = await create('admin');
    expect(res.statusCode).toBe(429);
    expect(errCode(res)).toBe('support_total_limit');
    expect((res.json() as { error: { message: string } }).error.message).toContain('500');
    expect((await create('other')).statusCode).toBe(201);
  });

  it('the hourly limit is read before a file is decoded: a bad file does not hide a 429', async () => {
    await seed(k.ids.org, await userId('admin'), SUPPORT_LIMITS.perHour.ticketsUser, {
      status: 'resolved',
    });
    const bad = { name: 'x.png', data: Buffer.from('not an image at all').toString('base64') };
    const res = await create('admin', { ...base, attachments: [bad] });
    expect(res.statusCode).toBe(429);
    expect(errCode(res)).toBe('support_rate_limited');
  });

  it('only three uploads are decoded at once: the next one gets 503 with Retry-After, text needs no slot', async () => {
    const held = [sharedUploadGate.enter(), sharedUploadGate.enter(), sharedUploadGate.enter()];
    try {
      const busy = await create('admin', { ...base, attachments: [file()] });
      expect(busy.statusCode).toBe(503);
      expect(errCode(busy)).toBe('support_busy');
      expect(busy.headers['retry-after']).toBe('5');
      expect(await k.db.supportTicket.count({ where: { organizationId: k.ids.org } })).toBe(0);
      expect((await create('admin')).statusCode).toBe(201);
    } finally {
      for (const release of held) release();
    }
    expect((await create('admin', { ...base, attachments: [file()] })).statusCode).toBe(201);
    expect(sharedUploadGate.inUse).toBe(0);
  });

  it('gives the slot back after a refused file', async () => {
    const bad = { name: 'x.png', data: Buffer.from('not an image at all').toString('base64') };
    for (let i = 0; i < 5; i += 1) {
      expect((await create('admin', { ...base, attachments: [bad] })).statusCode).toBe(415);
    }
    expect(sharedUploadGate.inUse).toBe(0);
  });

  it('the list says that a clinic may write', async () => {
    const list = (await k.call('GET', TICKETS, 'admin')).json() as { canWrite: boolean };
    expect(list.canWrite).toBe(true);
  });
});

describe('help articles', () => {
  const article = (slug: string, over: object = {}) =>
    k.db.kbArticle.create({
      data: {
        slug: `sup-${slug}`,
        category: 'screens',
        title: `Стаття ${slug}`,
        body: `Текст про ${slug} і парасольку`,
        published: true,
        updatedBy: 'test@platform.test',
        ...over,
      },
    });
  const list = async (query = '', who = 'viewer') =>
    (
      (await k.call('GET', `/api/help/articles${query}`, who)).json() as {
        items: { slug: string }[];
      }
    ).items
      .map((i) => i.slug)
      .filter((s) => s.startsWith('sup-'));

  it('every role reads the published ones, an anonymous visitor reads nothing', async () => {
    await article('one');
    await article('draft', { published: false });
    expect((await k.call('GET', '/api/help/articles')).statusCode).toBe(401);
    for (const who of ['viewer', 'editor', 'admin']) {
      expect(await list('', who), who).toEqual(['sup-one']);
    }
  });

  it('the list has no text; one article has it; a draft is a 404', async () => {
    await article('one');
    await article('draft', { published: false });
    const res = await k.call('GET', '/api/help/articles', 'viewer');
    expect(res.body).not.toContain('парасольку');
    const one = await k.call('GET', '/api/help/articles/sup-one', 'viewer');
    expect(one.statusCode).toBe(200);
    expect((one.json() as { body: string }).body).toContain('парасольку');
    expect((await k.call('GET', '/api/help/articles/sup-draft', 'viewer')).statusCode).toBe(404);
    expect((await k.call('GET', '/api/help/articles/nothing', 'viewer')).statusCode).toBe(404);
    expect((await k.call('GET', '/api/help/articles/Bad%20Slug', 'viewer')).statusCode).toBe(400);
  });

  it('searches by words in the title and in the text, all words, any case', async () => {
    await article('alpha', { body: 'Підключення екрана кодом' });
    await article('beta', { body: 'Сповіщення про офлайн' });
    expect(await list('?q=ПІДКЛЮЧЕННЯ')).toEqual(['sup-alpha']);
    expect(await list('?q=сповіщення офлайн')).toEqual(['sup-beta']);
    expect(await list('?q=підключення офлайн')).toEqual([]);
    expect(await list('?q=Стаття')).toEqual(['sup-alpha', 'sup-beta']);
    // LIKE wildcards typed by the user are plain text.
    expect(await list('?q=%25')).toEqual([]);
    expect(
      (await k.call('GET', `/api/help/articles?q=${'a'.repeat(101)}`, 'viewer')).statusCode,
    ).toBe(400);
  });
});
