// СА-8 (ADR 0047): the knowledge base of the superadmin.
import { randomUUID } from 'node:crypto';
import { KB_LIMITS } from '@medtablo/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errCode } from '../test-kit.js';
import { makeClientsKit, type ClientsKit } from '../clients/test-support.js';

const TAG = `kb${randomUUID().slice(0, 6)}`;
let c: ClientsKit;
const article = (slug: string, over: Record<string, unknown> = {}) => ({
  slug: `${TAG}-${slug}`,
  category: 'screens',
  title: `Стаття ${slug}`,
  body: '# Заголовок\n\nТекст зі [сторінкою](https://example.org).',
  published: true,
  ...over,
});

beforeAll(async () => {
  c = await makeClientsKit('pkb');
}, 600_000);
afterAll(async () => {
  await c.k.db.kbArticle.deleteMany({ where: { slug: { startsWith: TAG } } });
  await c.close();
});

describe('articles', () => {
  it('the owner and the manager create, read, change and delete; an anonymous visitor gets 401', async () => {
    const created = await c.as('manager')('POST', '/kb/articles', article('one'));
    expect(created.statusCode).toBe(201);
    const { id } = created.json() as { id: string };
    expect(created.json()).toMatchObject({
      slug: `${TAG}-one`,
      published: true,
      titleEn: null,
      sortOrder: 100,
      updatedBy: c.k.email('manager'),
    });
    const listed = (await c.as('owner')('GET', '/kb/articles')).json() as {
      items: { id: string; body: string }[];
    };
    expect(listed.items.find((i) => i.id === id)?.body).toContain('Заголовок');

    const changed = await c.as('owner')('PUT', `/kb/articles/${id}`, {
      ...article('one'),
      title: 'Нова назва',
      published: false,
      titleEn: 'New title',
      bodyEn: 'English text',
    });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({
      title: 'Нова назва',
      published: false,
      updatedBy: c.k.email('owner'),
    });

    for (const [method, url, payload] of [
      ['GET', '/kb/articles'],
      ['POST', '/kb/articles', article('x')],
      ['PUT', `/kb/articles/${id}`, article('one')],
      ['DELETE', `/kb/articles/${id}`],
    ] as const) {
      expect((await c.as(null)(method as 'GET', url, payload)).statusCode, method).toBe(401);
    }

    expect((await c.as('manager')('DELETE', `/kb/articles/${id}`)).statusCode).toBe(204);
    expect(await c.k.db.kbArticle.count({ where: { id } })).toBe(0);
    expect((await c.as('manager')('DELETE', `/kb/articles/${id}`)).statusCode).toBe(404);
    expect((await c.as('manager')('PUT', `/kb/articles/${id}`, article('one'))).statusCode).toBe(
      404,
    );
  });

  it('keeps the slug unique: 409 on create and on rename', async () => {
    const first = (await c.as('owner')('POST', '/kb/articles', article('dup'))).json() as {
      id: string;
    };
    const again = await c.as('owner')('POST', '/kb/articles', article('dup'));
    expect(again.statusCode).toBe(409);
    expect(errCode(again)).toBe('slug_taken');
    const other = (await c.as('owner')('POST', '/kb/articles', article('dup2'))).json() as {
      id: string;
    };
    expect(
      (await c.as('owner')('PUT', `/kb/articles/${other.id}`, article('dup'))).statusCode,
    ).toBe(409);
    // Saving an article under its own slug is fine.
    expect(
      (await c.as('owner')('PUT', `/kb/articles/${first.id}`, article('dup', { title: 'Інша' })))
        .statusCode,
    ).toBe(200);
  });

  it('refuses bad slugs, unknown categories, control characters, long texts and extra fields', async () => {
    for (const bad of [
      article('x', { slug: 'Bad Slug' }),
      article('x', { slug: 'a_b' }),
      article('x', { slug: `${'a'.repeat(KB_LIMITS.slug.max + 1)}` }),
      article('x', { category: 'billing' }),
      article('x', { title: '' }),
      article('x', { title: 'a\u202Eb' }),
      article('x', { body: '' }),
      article('x', { body: 'a'.repeat(KB_LIMITS.body.max + 1) }),
      article('x', { sortOrder: 10_000 }),
      article('x', { extra: 1 }),
      { slug: `${TAG}-y` },
    ]) {
      const res = await c.as('owner')('POST', '/kb/articles', bad);
      expect(res.statusCode, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
  });

  it('stores HTML as text and journals the slug and the title, never the text', async () => {
    const html = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const res = await c.as('owner')('POST', '/kb/articles', article('html', { body: html }));
    expect(res.statusCode).toBe(201);
    const { id } = res.json() as { id: string };
    expect((await c.k.db.kbArticle.findUniqueOrThrow({ where: { id } })).body).toBe(html);
    const rows = await c.k.db.auditLog.findMany({ where: { entityId: id, action: 'kb.create' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: 'platform', organizationId: null });
    expect(JSON.stringify(rows)).not.toContain('script');
  });
});

describe('starter articles', () => {
  it('the migration put four published articles in the screens and support categories', async () => {
    const rows = await c.k.db.kbArticle.findMany({ where: { updatedBy: 'system' } });
    expect(rows.map((r) => r.slug).sort()).toEqual(
      ['android-tv-app', 'contact-support', 'offline-screen-notices', 'pair-screen'].sort(),
    );
    expect(rows.every((r) => r.published)).toBe(true);
    expect(rows.filter((r) => r.category === 'screens')).toHaveLength(3);
  });
});
