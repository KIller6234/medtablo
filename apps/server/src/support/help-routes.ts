// The help of the cabinet (КК-7, ADR 0047): the published articles of the knowledge base. Every role
// of every clinic reads the same articles, so the read goes through the plain client on purpose and
// asks for published ones only; the tenant client refuses KbArticle.
//   GET /api/help/articles?q=       the list, without the text; `q` = words that must all appear
//   GET /api/help/articles/:slug    one article with its text
import {
  KB_LIMITS,
  KB_SLUG_RE,
  kbPublicSummarySchema,
  supportSearchSchema,
  type KbPublicArticle,
} from '@medtablo/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { guard } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError, validate } from '../http-errors.js';

const LIST_MAX = 300;
const WORDS_MAX = 5;

const query = z.strictObject({ q: supportSearchSchema.optional() });
const params = z.strictObject({ slug: z.string().max(KB_LIMITS.slug.max).regex(KB_SLUG_RE) });

/** A LIKE pattern typed by a person is plain text. */
const contains = (value: string) => ({
  contains: value.replace(/[\\%_]/g, '\\$&'),
  mode: 'insensitive' as const,
});

export const SUMMARY = {
  id: true,
  slug: true,
  category: true,
  title: true,
  titleEn: true,
  sortOrder: true,
  updatedAt: true,
} as const;

/** Every word must be in the title or in the text (either language). */
export function searchWhere(q: string | undefined): Prisma.KbArticleWhereInput {
  const words = (q ?? '').split(/\s+/).filter(Boolean).slice(0, WORDS_MAX);
  return {
    published: true,
    AND: words.map((w) => ({
      OR: [
        { title: contains(w) },
        { body: contains(w) },
        { titleEn: contains(w) },
        { bodyEn: contains(w) },
      ],
    })),
  };
}

export function registerHelpRoutes(app: FastifyInstance, deps: { db: PrismaClient }): void {
  const { db } = deps;
  const any = { onRequest: guard() };

  app.get('/api/help/articles', any, async (req, reply) => {
    const { q } = validate(req).query(query);
    const rows = await db.kbArticle.findMany({
      where: searchWhere(q),
      select: SUMMARY,
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }, { title: 'asc' }],
      take: LIST_MAX,
    });
    reply.header('cache-control', 'no-store');
    return {
      items: rows.map((r) =>
        kbPublicSummarySchema.parse({ ...r, updatedAt: r.updatedAt.toISOString() }),
      ),
    };
  });

  app.get('/api/help/articles/:slug', any, async (req, reply): Promise<KbPublicArticle> => {
    const { slug } = validate(req).params(params);
    const row = await db.kbArticle.findFirst({ where: { slug, published: true } });
    if (!row) throw new AppError(404, 'not_found', 'Статтю не знайдено');
    reply.header('cache-control', 'no-store');
    return {
      id: row.id,
      slug: row.slug,
      category: row.category as KbPublicArticle['category'],
      title: row.title,
      titleEn: row.titleEn,
      body: row.body,
      bodyEn: row.bodyEn,
      sortOrder: row.sortOrder,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}
