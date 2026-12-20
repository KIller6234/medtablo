import {
  mailTemplateListSchema,
  mailTemplatePreviewResultSchema,
  type MailTemplateInput,
  type MailTemplateKind,
  type MailTemplateLang,
  type MailTemplateList,
  type MailTemplatePreview,
} from '@medtablo/shared';
import { request } from './client.js';

const one = (kind: MailTemplateKind, lang: MailTemplateLang) =>
  `/api/mail-templates/${kind}/${lang}`;

export const getMailTemplates = (signal?: AbortSignal): Promise<MailTemplateList> =>
  request('GET', '/api/mail-templates', {
    schema: mailTemplateListSchema,
    ...(signal ? { signal } : {}),
  });

export const saveMailTemplate = (
  kind: MailTemplateKind,
  lang: MailTemplateLang,
  body: MailTemplateInput,
): Promise<void> => request('PUT', one(kind, lang), { body });

export const resetMailTemplate = (kind: MailTemplateKind, lang: MailTemplateLang): Promise<void> =>
  request('DELETE', one(kind, lang));

export const previewMailTemplate = (
  kind: MailTemplateKind,
  lang: MailTemplateLang,
  body: MailTemplateInput,
): Promise<MailTemplatePreview> =>
  request('POST', '/api/mail-templates/preview', {
    body: { kind, lang, ...body },
    schema: mailTemplatePreviewResultSchema,
  });
