// The cabinet side of the own mail texts (P2.13, ADR 0044): administrator only. The journal gets the
// kind, the language and the lengths, never the text.
import {
  MAIL_PLACEHOLDERS,
  MAIL_PREVIEW_VARS,
  MAIL_TEMPLATE_DEFAULTS,
  MAIL_TEMPLATE_KINDS,
  MAIL_TEMPLATE_LIMITS,
  mailTemplateInputSchema,
  mailTemplateKindSchema,
  mailTemplateLangSchema,
  mailTemplatePreviewSchema,
  mailTemplateProblems,
  renderMailTemplate,
  type MailTemplateKind,
  type MailTemplateLang,
  type MailTemplateList,
  type MailTemplatePreview,
} from '@medtablo/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { guard, tenantDb } from '../auth/index.js';
import type { PrismaClient } from '../db.js';
import { AppError, validate } from '../http-errors.js';
import { withConflictRetry } from '../tx-errors.js';
import { oneLine } from './templates.js';

export interface OrgRate {
  max: number;
  windowMs: number;
}
const DEFAULT_RATE: OrgRate = { max: 20, windowMs: 60_000 };

/** Fixed window per clinic (not per user: two administrators share the budget). */
export function createOrgLimiter(rate: OrgRate, clock: () => number = Date.now) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (organizationId: string): void => {
    const now = clock();
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    const cur = hits.get(organizationId) ?? { count: 0, resetAt: now + rate.windowMs };
    cur.count += 1;
    hits.set(organizationId, cur);
    if (cur.count > rate.max) {
      throw new AppError(429, 'too_many_requests', 'Забагато запитів, спробуйте пізніше');
    }
  };
}

const notFound = () => new AppError(404, 'not_found', 'Такого листа або мови немає');

function target(req: FastifyRequest): { kind: MailTemplateKind; lang: MailTemplateLang } {
  const p = req.params as { kind: string; lang: string };
  const kind = mailTemplateKindSchema.safeParse(p.kind);
  const lang = mailTemplateLangSchema.safeParse(p.lang);
  if (!kind.success || !lang.success) throw notFound();
  return { kind: kind.data, lang: lang.data };
}

function journal(
  req: FastifyRequest,
  verb: 'update' | 'reset',
  id: string,
  kind: MailTemplateKind,
  lang: MailTemplateLang,
  text?: { subject: string; body: string },
): void {
  req.audit = {
    entity: 'mail-template',
    action: `mailtemplate.${verb}`,
    entityId: id,
    details: {
      kind,
      lang,
      ...(text ? { subjectLength: text.subject.length, bodyLength: text.body.length } : {}),
    },
  };
}

export function registerMailTemplateRoutes(
  app: FastifyInstance,
  deps: { db: PrismaClient; rate?: OrgRate },
): void {
  const { db } = deps;
  const limit = createOrgLimiter(deps.rate ?? DEFAULT_RATE);
  const admin = { onRequest: guard('admin') };

  app.get('/api/mail-templates', admin, async (req, reply): Promise<MailTemplateList> => {
    const rows = await tenantDb(req, db).mailTemplate.findMany({
      select: { kind: true, lang: true, subject: true, body: true, updatedAt: true },
    });
    const custom = (kind: MailTemplateKind, lang: MailTemplateLang) => {
      const r = rows.find((x) => x.kind === kind && x.lang === lang);
      return r ? { subject: r.subject, body: r.body, updatedAt: r.updatedAt.toISOString() } : null;
    };
    reply.header('cache-control', 'no-store');
    return {
      limits: { ...MAIL_TEMPLATE_LIMITS },
      items: MAIL_TEMPLATE_KINDS.map((kind) => ({
        kind,
        placeholders: [...MAIL_PLACEHOLDERS[kind]],
        langs: {
          uk: { default: MAIL_TEMPLATE_DEFAULTS[kind].uk, custom: custom(kind, 'uk') },
          en: { default: MAIL_TEMPLATE_DEFAULTS[kind].en, custom: custom(kind, 'en') },
        },
      })),
    };
  });

  app.put('/api/mail-templates/:kind/:lang', admin, async (req) => {
    const { kind, lang } = target(req);
    limit(req.auth!.user.organizationId);
    const body = validate(req).body(mailTemplateInputSchema);
    const problems = mailTemplateProblems(kind, body);
    if (problems.length > 0) {
      throw new AppError(400, 'invalid_mail_template', problems.join('; '), problems);
    }
    const scoped = tenantDb(req, db);
    const userId = req.auth!.user.id;
    const row = await withConflictRetry(() =>
      scoped.$transaction(
        async (tx) => {
          const old = await tx.mailTemplate.findFirst({
            where: { kind, lang },
            select: { id: true },
          });
          if (old) {
            return tx.mailTemplate.update({
              where: { id: old.id },
              data: { subject: body.subject, body: body.body, updatedBy: userId },
              select: { id: true, updatedAt: true },
            });
          }
          return tx.mailTemplate.create({
            // organizationId is added by the tenant client.
            data: {
              kind,
              lang,
              subject: body.subject,
              body: body.body,
              updatedBy: userId,
            } as never,
            select: { id: true, updatedAt: true },
          });
        },
        { isolationLevel: 'Serializable' },
      ),
    );
    journal(req, 'update', row.id, kind, lang, body);
    return { ...body, updatedAt: row.updatedAt.toISOString() };
  });

  app.delete('/api/mail-templates/:kind/:lang', admin, async (req, reply) => {
    const { kind, lang } = target(req);
    const scoped = tenantDb(req, db);
    const old = await scoped.mailTemplate.findFirst({
      where: { kind, lang },
      select: { id: true },
    });
    if (old) {
      await scoped.mailTemplate.deleteMany({ where: { id: old.id } });
      journal(req, 'reset', old.id, kind, lang);
    }
    return reply.code(204).send();
  });

  /** Example data only: nothing of the clinic, no session value, no real link. */
  app.post('/api/mail-templates/preview', admin, async (req): Promise<MailTemplatePreview> => {
    limit(req.auth!.user.organizationId);
    const body = validate(req).body(mailTemplatePreviewSchema);
    const problems = mailTemplateProblems(body.kind, body);
    if (problems.length > 0) return { subject: '', body: '', problems };
    const vars = MAIL_PREVIEW_VARS[body.lang];
    return {
      subject: oneLine(renderMailTemplate(body.subject, vars), 250),
      body: renderMailTemplate(body.body, vars),
      problems: [],
    };
  });
}
