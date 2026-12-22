// ADR 0047: the migration `20261226100000_support` keeps its own rules, whatever writes the rows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrisma } from '../db.js';

const db = createPrisma();
let org: string;
let ticket: string;
let message: string;

beforeAll(async () => {
  org = (await db.organization.create({ data: { name: 'support-schema clinic' } })).id;
  ticket = (
    await db.supportTicket.create({
      data: { organizationId: org, subject: 'Тема', createdBy: 'u', createdByName: 'U' },
    })
  ).id;
  message = (
    await db.supportMessage.create({
      data: {
        organizationId: org,
        ticketId: ticket,
        author: 'client',
        authorId: 'u',
        authorName: 'U',
        body: 'x',
      },
    })
  ).id;
});
afterAll(async () => {
  await db.kbArticle.deleteMany({ where: { slug: { startsWith: 'schema-' } } });
  await db.supportNote.deleteMany({ where: { organizationId: org } });
  await db.organization.delete({ where: { id: org } });
  await db.$disconnect();
});

const ticketData = (over: object) => ({
  organizationId: org,
  subject: 'Тема',
  createdBy: 'u',
  createdByName: 'U',
  ...over,
});
const fileData = (over: object) => ({
  organizationId: org,
  ticketId: ticket,
  messageId: message,
  name: 'a.png',
  mime: 'image/png',
  bytes: 3,
  sha256: 'x',
  data: Buffer.from([1, 2, 3]),
  ...over,
});
const article = (over: object) => ({
  slug: 'schema-a',
  category: 'screens',
  title: 'T',
  body: 'B',
  updatedBy: 'x',
  ...over,
});

describe('SupportTicket', () => {
  it('refuses an unknown status, category and sender, a short or long subject and a silly count', async () => {
    for (const bad of [
      { status: 'closed' },
      { category: 'billing' },
      { lastMessageBy: 'robot' },
      { subject: 'ab' },
      { subject: 'a'.repeat(151) },
      { messageCount: 0 },
      { messageCount: 1001 },
    ]) {
      await expect(
        db.supportTicket.create({ data: ticketData(bad) }),
        JSON.stringify(bad),
      ).rejects.toThrow();
    }
  });

  it('starts as new, from the client, with one message', async () => {
    const t = await db.supportTicket.findUniqueOrThrow({ where: { id: ticket } });
    expect(t).toMatchObject({
      status: 'new',
      category: 'other',
      lastMessageBy: 'client',
      messageCount: 1,
    });
  });
});

describe('SupportMessage and SupportAttachment', () => {
  it('refuses an unknown author and an empty or over-long text', async () => {
    const base = { organizationId: org, ticketId: ticket, authorId: 'u', authorName: 'U' };
    for (const bad of [
      { author: 'bot', body: 'x' },
      { author: 'client', body: '' },
      { author: 'client', body: 'a'.repeat(5001) },
    ]) {
      await expect(
        db.supportMessage.create({ data: { ...base, ...bad } }),
        JSON.stringify(bad).slice(0, 40),
      ).rejects.toThrow();
    }
  });

  it('keeps to the four types, to 2 MiB and to the real size of the bytes', async () => {
    for (const bad of [
      { mime: 'image/svg+xml' },
      { mime: 'text/html' },
      { bytes: 0, data: Buffer.alloc(0) },
      { bytes: 2 * 1024 * 1024 + 1, data: Buffer.alloc(2 * 1024 * 1024 + 1) },
      { bytes: 5 }, // the column says 5, the bytes are 3
      { name: '' },
      { name: 'a'.repeat(101) },
    ]) {
      await expect(
        db.supportAttachment.create({ data: fileData(bad) }),
        JSON.stringify(bad).slice(0, 40),
      ).rejects.toThrow();
    }
    await expect(
      db.supportAttachment.create({ data: fileData({ mime: 'application/pdf' }) }),
    ).resolves.toBeTruthy();
  });

  it('removes messages and files with the request', async () => {
    const t = await db.supportTicket.create({ data: ticketData({}) });
    const m = await db.supportMessage.create({
      data: {
        organizationId: org,
        ticketId: t.id,
        author: 'team',
        authorId: 'p',
        authorName: 'P',
        body: 'x',
      },
    });
    await db.supportAttachment.create({ data: fileData({ ticketId: t.id, messageId: m.id }) });
    await db.supportTicket.delete({ where: { id: t.id } });
    expect(await db.supportMessage.count({ where: { ticketId: t.id } })).toBe(0);
    expect(await db.supportAttachment.count({ where: { ticketId: t.id } })).toBe(0);
  });
});

describe('SupportNote and KbArticle', () => {
  it('refuses an empty or long note', async () => {
    const base = { organizationId: org, ticketId: ticket, authorId: 'p', authorName: 'P' };
    await expect(db.supportNote.create({ data: { ...base, body: '' } })).rejects.toThrow();
    await expect(
      db.supportNote.create({ data: { ...base, body: 'a'.repeat(2001) } }),
    ).rejects.toThrow();
  });

  it('refuses a bad slug, category, texts and order, and a repeated slug', async () => {
    for (const bad of [
      { slug: 'Bad' },
      { slug: 'a_b' },
      { slug: 'a--b' },
      { slug: `a${'b'.repeat(80)}` },
      { category: 'x' },
      { title: '' },
      { body: '' },
      { body: 'a'.repeat(20_001) },
      { titleEn: '' },
      { sortOrder: 10_000 },
    ]) {
      await expect(
        db.kbArticle.create({ data: article(bad) }),
        JSON.stringify(bad).slice(0, 40),
      ).rejects.toThrow();
    }
    await db.kbArticle.create({ data: article({}) });
    await expect(db.kbArticle.create({ data: article({}) })).rejects.toThrow();
  });
});
