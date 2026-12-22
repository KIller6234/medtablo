import {
  kbPublicArticleSchema,
  kbPublicListSchema,
  type KbPublicArticle,
  type KbPublicSummary,
} from '@medtablo/shared';
import { request } from './client.js';

export const listArticles = (query: string, signal?: AbortSignal): Promise<KbPublicSummary[]> =>
  request('GET', `/api/help/articles${query ? `?q=${encodeURIComponent(query)}` : ''}`, {
    schema: kbPublicListSchema,
    ...(signal ? { signal } : {}),
  }).then((r) => r.items);

export const getArticle = (slug: string, signal?: AbortSignal): Promise<KbPublicArticle> =>
  request('GET', `/api/help/articles/${encodeURIComponent(slug)}`, {
    schema: kbPublicArticleSchema,
    ...(signal ? { signal } : {}),
  });
