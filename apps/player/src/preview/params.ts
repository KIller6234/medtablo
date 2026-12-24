import {
  isPreviewTemplate,
  previewTitleOf,
  toThemeId,
  type PreviewTemplate,
  type ThemeId,
} from '@medtablo/shared';

export interface PreviewParams {
  template: PreviewTemplate;
  theme: ThemeId;
  /** One fixed language of the two built-in ones; null = the demo rotation (uk and en). */
  lang: 'uk' | 'en' | null;
}

/**
 * `/?preview=<template>&theme=<blue|green|contrast>&lang=<uk|en>` (ADR 0055): the template preview of the
 * cabinet. Null when there is no known template: the normal board starts. Read before anything of the shell runs.
 */
export function parsePreview(search: string): PreviewParams | null {
  const q = new URLSearchParams(search);
  const template = q.get('preview');
  if (!isPreviewTemplate(template)) return null;
  const lang = q.get('lang');
  return {
    template,
    theme: toThemeId(q.get('theme')),
    lang: lang === 'uk' || lang === 'en' ? lang : null,
  };
}

/** The tab title: stable (Ukrainian) per template, so it does not jump with the language rotation. */
export const previewTitle = previewTitleOf;
