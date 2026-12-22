// /api/platform/kb (СА-8): the articles of the knowledge base. The owner and the manager write
// (ADR 0047). The text is plain text with a tiny markup, never HTML: it is rendered by React as
// elements (packages/shared kb-render.ts). The journal gets the slug, the title and whether it is
// published, never the text.
import { kbArticleInputSchema, type KbPlatformArticle, type KbCategory } from '@medtablo/shared';
import type { FastifyRequest } from 'fastify';
import type { PrismaClient } from '../../db.js';
import { AppError, validate } from '../../http-errors.js';
import { isUniqueViolation } from '../../tx-errors.js';
import { writePlatformAudit } from '../audit.js';
import { platformGuard } from '../guard.js';
import type { PlatformModule } from '../modules.js';
import { idParams } from '../support/schemas.js';

const BODY_LIMIT = 128 * 1024;
const LIST_MAX = 500;
const REASONS = {
  create: 'Нова стаття бази знань',
  update: 'Зміна статті бази знань',
  delete: 'Видалення статті бази знань',
} as const;

type Row = Awaited<ReturnType<PrismaClient['kbArticle']['findFirstOrThrow']>>;
const view = (r: Row): KbPlatformArticle => ({
  id: r.id,
  slug: r.slug,
  category: r.category as KbCategory,
  title: r.title,
  titleEn: r.titleEn,
  body: r.body,
  bodyEn: r.bodyEn,
  sortOrder: r.sortOrder,
  published: r.published,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  updatedBy: r.updatedBy,
});
const short = (r: Pick<Row, 'slug' | 'title' | 'category' | 'published'>) => ({
  slug: r.slug,
  title: r.title,
  category: r.category,
  published: r.published,
});
const slugTaken = () => new AppError(409, 'slug_taken', 'Стаття з такою адресою (slug) уже є');
const notFound = () => new AppError(404, 'not_found', 'Статтю не знайдено');

export const kbModule: PlatformModule = (scope, { db, clientIp }) => {
  const any = { onRequest: platformGuard('owner', 'manager') };
  const write = { ...any, bodyLimit: BODY_LIMIT };
  const who = (req: FastifyRequest) => ({ actor: req.platform!.user, ip: clientIp(req) });

  scope.get('/kb/articles', any, async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    const rows = await db.kbArticle.findMany({
      orderBy: [{ category: 'asc' }, { sortOrder: 'asc' }, { title: 'asc' }],
      take: LIST_MAX,
    });
    return { items: rows.map(view) };
  });

  scope.post('/kb/articles', write, async (req, reply) => {
    const input = validate(req).body(kbArticleInputSchema);
    try {
      const row = await db.$transaction(async (tx) => {
        const created = await tx.kbArticle.create({
          data: { ...input, updatedBy: req.platform!.user.email },
        });
        await writePlatformAudit(tx, {
          ...who(req),
          action: 'kb.create',
          entity: 'kb_article',
          entityId: created.id,
          after: short(created),
          reason: REASONS.create,
        });
        return created;
      });
      reply.header('cache-control', 'no-store');
      return reply.status(201).send(view(row));
    } catch (err) {
      if (isUniqueViolation(err)) throw slugTaken();
      throw err;
    }
  });

  scope.put('/kb/articles/:id', write, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    const input = validate(req).body(kbArticleInputSchema);
    try {
      const row = await db.$transaction(async (tx) => {
        const before = await tx.kbArticle.findUnique({ where: { id } });
        if (!before) throw notFound();
        const updated = await tx.kbArticle.update({
          where: { id },
          data: { ...input, updatedBy: req.platform!.user.email },
        });
        await writePlatformAudit(tx, {
          ...who(req),
          action: 'kb.update',
          entity: 'kb_article',
          entityId: id,
          before: short(before),
          after: short(updated),
          reason: REASONS.update,
        });
        return updated;
      });
      reply.header('cache-control', 'no-store');
      return view(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw slugTaken();
      throw err;
    }
  });

  scope.delete('/kb/articles/:id', any, async (req, reply) => {
    const { id } = validate(req).params(idParams);
    await db.$transaction(async (tx) => {
      const before = await tx.kbArticle.findUnique({ where: { id } });
      if (!before) throw notFound();
      await tx.kbArticle.delete({ where: { id } });
      await writePlatformAudit(tx, {
        ...who(req),
        action: 'kb.delete',
        entity: 'kb_article',
        entityId: id,
        before: short(before),
        reason: REASONS.delete,
      });
    });
    return reply.status(204).send();
  });
};
