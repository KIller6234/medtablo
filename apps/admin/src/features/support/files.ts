// The files of a support message, prepared in the browser (КК-7, ADR 0047). The server decides the type
// from the bytes; here only what is cheap to say early: how many, how big, which extension.
import {
  SUPPORT_ATTACHMENT_TYPES,
  SUPPORT_LIMITS,
  type SupportAttachmentInput,
} from '@medtablo/shared';
import { t, tf } from '../../i18n/uk.js';

const EXTENSIONS = [...SUPPORT_ATTACHMENT_TYPES.map((x) => x.ext), 'jpeg'];
export const ACCEPT = EXTENSIONS.map((e) => `.${e}`).join(',');

/** The first problem with a chosen file list, as a sentence for the user, or null. */
export function checkFiles(files: readonly File[]): string | null {
  if (files.length > SUPPORT_LIMITS.attachment.perMessage) return t('support.form.tooMany');
  for (const f of files) {
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    if (!EXTENSIONS.includes(ext)) return tf('support.form.badType', { name: f.name });
    if (f.size > SUPPORT_LIMITS.attachment.maxBytes) {
      return tf('support.form.tooBig', { name: f.name });
    }
  }
  return null;
}

const readOne = (file: File): Promise<SupportAttachmentInput> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(tf('support.form.readFailed', { name: file.name })));
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      resolve({ name: file.name, data: text.slice(text.indexOf(',') + 1) });
    };
    reader.readAsDataURL(file);
  });

export const readFiles = (files: readonly File[]): Promise<SupportAttachmentInput[]> =>
  Promise.all(files.map(readOne));

export const sizeText = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? tf('support.units.mb', { n: (bytes / 1024 / 1024).toFixed(1) })
    : tf('support.units.kb', { n: Math.max(1, Math.round(bytes / 1024)) });
