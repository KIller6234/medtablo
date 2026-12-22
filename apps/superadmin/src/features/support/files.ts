// The files of an answer, prepared in the browser. The server decides the type from the bytes; here
// only what is cheap to say early: how many, how big, which extension.
import {
  SUPPORT_ATTACHMENT_TYPES,
  SUPPORT_LIMITS,
  type SupportAttachmentInput,
} from '@medtablo/shared';
import { t } from '../../i18n/uk.js';

const EXTENSIONS = [...SUPPORT_ATTACHMENT_TYPES.map((x) => x.ext), 'jpeg'];
export const ACCEPT = EXTENSIONS.map((e) => `.${e}`).join(',');
const named = (key: 'reply.tooBig' | 'reply.badType' | 'reply.readFailed', name: string) =>
  t(`support.${key}`).replace('{name}', () => name);

export function checkFiles(files: readonly File[]): string | null {
  if (files.length > SUPPORT_LIMITS.attachment.perMessage) return t('support.reply.tooMany');
  for (const f of files) {
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    if (!EXTENSIONS.includes(ext)) return named('reply.badType', f.name);
    if (f.size > SUPPORT_LIMITS.attachment.maxBytes) return named('reply.tooBig', f.name);
  }
  return null;
}

const readOne = (file: File): Promise<SupportAttachmentInput> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(named('reply.readFailed', file.name)));
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      resolve({ name: file.name, data: text.slice(text.indexOf(',') + 1) });
    };
    reader.readAsDataURL(file);
  });

export const readFiles = (files: readonly File[]): Promise<SupportAttachmentInput[]> =>
  Promise.all(files.map(readOne));

export const sizeText = (bytes: number): string =>
  t(bytes >= 1024 * 1024 ? 'support.units.mb' : 'support.units.kb').replace(
    '{n}',
    bytes >= 1024 * 1024
      ? (bytes / 1024 / 1024).toFixed(1)
      : String(Math.max(1, Math.round(bytes / 1024))),
  );
