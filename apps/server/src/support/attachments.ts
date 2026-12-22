// Files attached to a support message (КК-7, ADR 0047). Strict on purpose: the type comes from the
// first bytes of the file, never from the name or from anything the browser said; only PNG, JPEG,
// WebP and PDF; at most 3 files of 2 MiB per message. Nothing is decoded or rendered here: a file is
// stored as it came and handed out only as a download (see routes.ts).
import { createHash } from 'node:crypto';
import {
  SUPPORT_ATTACHMENT_TYPES,
  SUPPORT_LIMITS,
  UNSAFE_TEXT_RE,
  type SupportAttachmentInput,
  type SupportAttachmentMime,
} from '@medtablo/shared';
import { AppError } from '../http-errors.js';

const TYPES = new Map(SUPPORT_ATTACHMENT_TYPES.map((t) => [t.mime, t.ext]));

const startsWith = (b: Uint8Array, bytes: readonly number[], at = 0): boolean =>
  b.length >= at + bytes.length && bytes.every((v, i) => b[at + i] === v);

/** The type of the file by its first bytes, or null when it is none of the allowed ones. */
export function detectAttachmentType(bytes: Uint8Array): SupportAttachmentMime | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  // RIFF....WEBP
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return 'image/webp';
  }
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

const FORBIDDEN_NAME_CHARS = /[\\/:*?"<>|]/g;

/**
 * A name that is safe to show and to put in a header: no path, no control or bidi characters, no
 * leading dots, and the extension of the DETECTED type (a PDF sent as `photo.png` is `photo.pdf`).
 */
export function cleanFileName(raw: string, ext: string): string {
  let base = raw.normalize('NFC');
  base = base.slice(Math.max(base.lastIndexOf('/'), base.lastIndexOf('\\')) + 1);
  base = [...base].filter((ch) => !UNSAFE_TEXT_RE.test(ch)).join('');
  base = base.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  base = base
    .replace(FORBIDDEN_NAME_CHARS, '_')
    .replace(/^[.\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) base = 'file';
  const room = SUPPORT_LIMITS.attachment.nameMax - ext.length - 1;
  return `${[...base].slice(0, room).join('').trimEnd() || 'file'}.${ext}`;
}

export interface PreparedAttachment {
  name: string;
  mime: SupportAttachmentMime;
  bytes: number;
  sha256: string;
  data: Uint8Array<ArrayBuffer>;
}

/** Decodes and checks the files of one message; the first bad file refuses the whole message. */
export function prepareAttachments(
  inputs: readonly SupportAttachmentInput[],
): PreparedAttachment[] {
  if (inputs.length > SUPPORT_LIMITS.attachment.perMessage) {
    throw new AppError(400, 'attachment_count', 'Можна додати не більше 3 файлів');
  }
  return inputs.map((input) => {
    const buffer = Buffer.from(input.data, 'base64');
    if (buffer.length === 0) throw new AppError(400, 'attachment_empty', 'Файл порожній');
    if (buffer.length > SUPPORT_LIMITS.attachment.maxBytes) {
      throw new AppError(413, 'attachment_too_large', 'Файл завеликий: не більше 2 МБ');
    }
    const mime = detectAttachmentType(buffer);
    const ext = mime ? TYPES.get(mime) : undefined;
    if (!mime || !ext) {
      throw new AppError(
        415,
        'attachment_type',
        'Дозволені лише файли PNG, JPEG, WebP і PDF (тип перевіряється за вмістом)',
      );
    }
    // A view on the same memory: no second copy of up to 2 MiB. Small buffers come from Node's shared pool,
    // so those (a few KiB) are copied to keep the pool out of the database driver.
    const data =
      buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength
        ? new Uint8Array(buffer.buffer as ArrayBuffer, 0, buffer.length)
        : new Uint8Array(buffer);
    return {
      name: cleanFileName(input.name, ext),
      mime,
      bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'),
      data,
    };
  });
}

/** `Content-Disposition` of a download: always an attachment, the name in both the plain and the RFC 5987 form. */
export function attachmentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\;]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
